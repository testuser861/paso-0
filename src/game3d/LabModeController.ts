import * as THREE from 'three';
import {
  BUILDING_HEIGHTS_25D_YEAR,
  type BuildingHeights25dDataset,
} from '../world/streaming/buildingHeights25d';
import type { TileStreamer } from '../world/streaming/TileStreamer';
import type { AburraStreamingWorld } from './AburraStreamingWorld';

export interface LabHostAdapter {
  readonly streamer: TileStreamer;
  readonly world: AburraStreamingWorld;
  getRoadMode: () => 'clasico';
  setRoadMode: (mode: 'clasico') => void;
  setBuildingsVisible: (visible: boolean) => void;
  setTreesVisible: (visible: boolean) => void;
  rebuildAffectedTiles: (
    tileKeys: ReadonlyArray<string>,
    options?: { syncKeys?: ReadonlyArray<string>; priorityKey?: string }
  ) => void;
  onTileMounted: (listener: (tileKey: string) => void) => () => void;
  auditTileForLab: (tileKey: string) => { tileKey: string; counts: Partial<Record<InvariantId, number>>; total: number };
  setShowInvariantColors: (show: boolean) => void;
  focusAndLoadTileWithNeighbors: (tileKey: string) => Promise<{ centerX: number; centerY: number; centerZ: number } | null>;
  getActiveCamera: () => THREE.Camera | null;
  renderDiagnosticFrame?: () => HTMLCanvasElement | null;
  renderZenitalDiagnosticFrame?: (
    centerX: number,
    centerY: number,
    centerZ: number,
    spanM: number,
    sizePx: number
  ) => { canvas: HTMLCanvasElement; camera: THREE.OrthographicCamera } | null;
}
import {
  renderLabDiagnosticCapture,
  type LabDiagnosticCaptureResult,
} from './labDiagnosticRenderer';
import type { LabCaptureMode } from '../world/streaming/tunnelDiagnostics';
import {
  LAB_DEFAULT_CAMERA_NEAR,
  clampLabCameraYOffset,
  clampLabPitch,
  computeLabCameraNear,
  computeLabPanSpeed,
  computeLabVerticalSpeed,
  resolveLabWheelDelta,
  stepLabCameraYOffsetByWheel,
  stepLabDistanceByWheel,
} from './labCameraMath';
import {
  buildGoogleMapsSatelliteUrl,
  computeSatelliteZoomForSpanM,
  latLngToWorldXZ,
  worldXZToLatLng,
} from '../world/streaming/labDiagnosticCapture';
import {
  TileEditStore,
  computeTileEditHash,
  deleteLabDraftFromIdb,
  discoverAndLoadServerEdits,
  getTileAndNeighborKeys,
  loadAllLabDraftsFromIdb,
  parseTileKey,
  type ExportedTileFileEntry,
  type LabStoreChangeDetail,
  type LabTerrainCellEdit,
  type LabWorldPoint,
  type RoadClassId,
  type TileEditFile,
} from '../world/streaming/roadEdits';
import {
  computeSmartBridgePillars,
  type SmartPillarRoadObstacle,
} from '../world/streaming/bridgeSolver';
import {
  applyConstantSlope,
  checkRoadOverlapRules,
  closestPointOnSegmentXZ,
  computePolylineLengthM,
  computeSnapPoint,
  findLinkedJunctionNodes,
  findModularSegmentAtPoint,
  findRoadCrossingSplitPoints,
  getRoadPreset,
  interpolateFloatingDeckPoints,
  projectCutPointOnRoad,
  sampleQuadraticBezier,
  simplifyAndSmoothFreehand,
  smoothRoadHeights,
  splitPolylineAtPoint,
  tileKeyToCenterWorld,
  validateRoadDraft,
  worldToTileCoords,
  type LabDemolishScope,
  type LabDrawMode,
  type LabElevationMode,
  type LabSnapResult,
  type LabTerrainBrushMode,
  type LabToolId,
  type LabValidationMetrics,
  type LabWorldRoad,
  type LinkedJunctionNode,
  type ModularRoadSegment,
  type WorldBuildingFootprint,
} from '../world/streaming/labTools';
import {
  buildLabAreaIndex,
  findHoveredLabArea,
  type LabAreaIndex,
  type LabHoveredAreaInfo,
} from '../world/streaming/labAreaLabels';
import type { TileData, TileRail, TileWater } from '../world/streaming/types';
import type { InvariantId } from '../world/streaming/redVialAudit';

export interface LabUiSnapshot {
  activeTileKey: string;
  cameraX: number;
  cameraZ: number;
  cameraY: number;
  cameraYOffsetM: number;
  zoomDist: number;
  topDown: boolean;
  tool: LabToolId;
  roadClass: RoadClassId;
  drawMode: LabDrawMode;
  elevationOffsetM: number;
  buildCustomWidthM: number | null;
  buildEffectiveWidthM: number;
  buildSidewalkLeft: boolean;
  buildSidewalkRight: boolean;
  buildOneway: -1 | 0 | 1;
  buildElevationMode: LabElevationMode;
  demolishScope: LabDemolishScope;
  snapToRoads: boolean;
  snapAngles15: boolean;
  snapGuides: boolean;
  buildingsVisible: boolean;
  heights25dEnabled: boolean;
  heights25dLoaded: boolean;
  heights25dLoading: boolean;
  heights25dMatchedCount: number;
  heights25dTotalCount: number;
  heights25dYear: number;
  treesVisible: boolean;
  showTileBorders: boolean;
  showSlopeColors: boolean;
  showAreaLabels: boolean;
  hoveredArea: LabHoveredAreaInfo | null;
  hoveredAreaCursor: { x: number; y: number } | null;
  hoveredRoad: LabWorldRoad | null;
  selectedRoad: LabWorldRoad | null;
  selectedNodeIndex: number | null;
  selectedSegmentRange: { startIdx: number; endIdx: number; isPartial: boolean; lengthM: number } | null;
  editSegmentOnly: boolean;
  previewMetrics: LabValidationMetrics | null;
  snapLabel: string | null;
  errorMessage: string | null;
  statusMessage: string | null;
  canUndo: boolean;
  canRedo: boolean;
  editFiles: TileEditFile[];
  undownloadedTiles: string[];
  auditSummary: { tileKey: string; counts: Partial<Record<InvariantId, number>>; total: number } | null;
  showPlantaUnificada: boolean;
  terrainBrushMode: LabTerrainBrushMode;
  terrainBrushRadiusM: number;
  terrainBrushStrength: number;
  loadingTile: boolean;
  storeVersion: number;
}

export class LabModeController {
  readonly editStore: TileEditStore;
  private readonly adapter: LabHostAdapter;
  private readonly scene: THREE.Scene;
  private readonly onSnapshot: (snap: LabUiSnapshot) => void;

  private active = false;
  private disposed = false;

  // Camera state (Cities: Skylines orbit/pan rig)
  private targetX = 0;
  private targetZ = 0;
  private targetY = 0;
  private cameraYOffsetM = 0;
  private savedCameraNear: number | null = null;
  private distance = 180;
  private yaw = 0.6;
  private pitch = 0.78;
  private topDown = false;
  private savedPitchBeforeTopDown = 0.78;

  // View toggles
  private buildingsVisible = true;
  private heights25dEnabled = true;
  private heights25dLoaded = true;
  private heights25dLoading = false;
  private heights25dDataset: BuildingHeights25dDataset | null = null;
  private treesVisible = true;
  private showTileBorders = true;
  private showSlopeColors = false;
  private showPlantaUnificada = false;
  private loadingTile = false;

  // Active tool & options
  private tool: LabToolId = 'build';
  private roadClass: RoadClassId = 2;
  private drawMode: LabDrawMode = 'straight';
  private elevationOffsetM = 0;
  private buildCustomWidthM: number | null = null;
  private buildSidewalkLeft = true;
  private buildSidewalkRight = true;
  private buildOneway: -1 | 0 | 1 = 0;
  private buildElevationMode: LabElevationMode = 'auto';
  private demolishScope: LabDemolishScope = 'segment';
  private snapToRoads = true;
  private snapAngles15 = false;
  private snapGuides = true;

  // Terrain brush (Stage 5)
  private terrainBrushMode: LabTerrainBrushMode = 'raise';
  private terrainBrushRadiusM = 28;
  private terrainBrushStrength = 1.5;
  private terrainDragging = false;
  private terrainFlattenY: number | null = null;
  private pendingTerrainCells = new Map<string, LabTerrainCellEdit>();
  private lastTerrainStrokeMs = 0;

  // Cached scene snapshot for responsive snapping/picking
  private cachedRoads: LabWorldRoad[] = [];
  private cachedBuildings: WorldBuildingFootprint[] = [];
  private cachedAreaIndex: LabAreaIndex = { polygons: [], pois: [], waterLines: [] };
  private lastCacheRefreshMs = 0;
  private activeTileKey = '0_0';

  // Selection & drawing state
  private showAreaLabels = true;
  private hoveredArea: LabHoveredAreaInfo | null = null;
  private hoveredAreaCursor: { x: number; y: number } | null = null;
  private readonly areaCursorListeners = new Set<(pos: { x: number; y: number } | null) => void>();
  private hoveredRoad: LabWorldRoad | null = null;
  private hoveredSegment: ModularRoadSegment | null = null;
  private hoveredHandle: { kind: 'node' | 'mid'; index: number } | null = null;
  private splitCutPreviewPoint: LabWorldPoint | null = null;
  private selectedRoadOsmId: number | null = null;
  private selectedSegmentRange: { startIdx: number; endIdx: number; isPartial: boolean; lengthM: number } | null = null;
  private editSegmentOnly = true;
  private selectedNodeIndex: number | null = null;
  private buildPoints: LabWorldPoint[] = [];
  private freehandRaw: LabWorldPoint[] = [];
  private freehandDragging = false;
  private connectStartPoint: LabWorldPoint | null = null;
  private cursorWorld: LabWorldPoint | null = null;
  private lastSnap: LabSnapResult = { x: 0, z: 0, kind: 'none' };
  private lastMetrics: LabValidationMetrics | null = null;

  // Drag state
  private pointerMode: 'none' | 'pan' | 'orbit' | 'dragNode' | 'dragMid' | 'dragHeight' = 'none';
  private dragLastX = 0;
  private dragLastY = 0;
  private dragMoved = false;
  private dragNodeIdx = -1;
  private dragMidSegIdx = -1;
  private dragStartY = 0;
  private dragInitialNodeY = 0;
  private workingRoadPoints: LabWorldPoint[] | null = null;
  private linkedDragNodes: Array<{ item: LinkedJunctionNode; points: LabWorldPoint[] }> = [];

  // Keyboard held state for smooth camera pan/rotate
  private readonly keysHeld = new Set<string>();

  // Status feedback
  private errorMessage: string | null = null;
  private errorUntilMs = 0;
  private statusMessage: string | null = null;
  private statusUntilMs = 0;
  private auditSummary: LabUiSnapshot['auditSummary'] = null;

  // Three.js overlay group & reusable materials
  private readonly overlayGroup = new THREE.Group();
  private readonly bordersGroup = new THREE.Group();
  private readonly slopeGroup = new THREE.Group();
  private readonly roadHighlightGroup = new THREE.Group();
  private readonly areaHighlightGroup = new THREE.Group();
  private readonly optimisticOverlayGroup = new THREE.Group();
  private readonly ghostGroup = new THREE.Group();
  private readonly handlesGroup = new THREE.Group();
  private readonly guideGroup = new THREE.Group();
  private readonly brushRingMesh: THREE.Mesh;
  private readonly snapRingMesh: THREE.Mesh;
  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();

  private readonly matValidGhost = new THREE.MeshBasicMaterial({
    color: 0x22c55e,
    transparent: true,
    opacity: 0.58,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  private readonly matInvalidGhost = new THREE.MeshBasicMaterial({
    color: 0xef4444,
    transparent: true,
    opacity: 0.62,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  private readonly matHoverRoad = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.5,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  private readonly matDemolishRoad = new THREE.MeshBasicMaterial({
    color: 0xf43f5e,
    transparent: true,
    opacity: 0.68,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  private readonly matSelectedRoad = new THREE.MeshBasicMaterial({
    color: 0xfacc15,
    transparent: true,
    opacity: 0.52,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  private readonly matNodeHandle = new THREE.MeshBasicMaterial({ color: 0x06b6d4 });
  private readonly matNodeSelected = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
  private readonly matMidHandle = new THREE.MeshBasicMaterial({ color: 0xf59e0b });
  private readonly matGuideLine = new THREE.LineBasicMaterial({
    color: 0xf472b6,
    transparent: true,
    opacity: 0.9,
  });
  private readonly matTileBorderMain = new THREE.LineBasicMaterial({ color: 0x22d3ee });
  private readonly matTileBorderNbr = new THREE.LineBasicMaterial({
    color: 0xfbbf24,
    transparent: true,
    opacity: 0.55,
  });
  private readonly matAreaOutline = new THREE.LineBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.95,
    depthTest: false,
  });
  private readonly matAreaPoint = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.72,
    side: THREE.DoubleSide,
    depthWrite: false,
    depthTest: false,
  });

  private readonly matOptimisticRoad = new THREE.MeshBasicMaterial({
    color: 0x3f434a,
    transparent: true,
    opacity: 0.92,
    side: THREE.DoubleSide,
  });
  private readonly matOptimisticErase = new THREE.MeshBasicMaterial({
    color: 0x4b5c49,
    transparent: true,
    opacity: 0.88,
    side: THREE.DoubleSide,
  });
  private readonly matPreviewPillarClear = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  });
  private readonly matPreviewPillarShifted = new THREE.MeshBasicMaterial({
    color: 0xf59e0b,
    transparent: true,
    opacity: 0.84,
    depthWrite: false,
  });

  private readonly unsubscribeStore: () => void;
  private readonly unsubscribeTileMounted: () => void;
  private readonly pendingAsyncTileKeys = new Set<string>();
  private readonly optimisticMeshesByTile = new Map<string, THREE.Object3D[]>();
  private sceneCacheDirty = true;
  private slopeOverlayDirty = false;
  private highlightsDirty = false;
  private lastEmitMs = 0;
  private initializedEdits = false;
  private slopeOverlayBuiltAtVersion = -1;
  private slopeOverlayTileKey = '';

  // Scratch objects and cached arrays to avoid GC churn on every pointermove/frame
  private readonly fallbackPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly fallbackHitPt = new THREE.Vector3();
  private pendingPointerMove: { clientX: number; clientY: number; shiftKey: boolean } | null = null;
  private cachedEditStoreVersion = -1;
  private cachedEditFiles: TileEditFile[] = [];
  private cachedUndownloadedTiles: string[] = [];
  private lastEmittedSnapLabel: string | null = null;
  private readonly sharedNodeHandleGeo = new THREE.SphereGeometry(1, 10, 8);
  private readonly sharedMidHandleGeo = new THREE.BoxGeometry(1.9, 1.0, 1.9);
  private readonly slopeMats: ReadonlyArray<THREE.MeshBasicMaterial> = [
    new THREE.MeshBasicMaterial({ color: 0x22c55e, transparent: true, opacity: 0.72, side: THREE.DoubleSide, depthWrite: false }),
    new THREE.MeshBasicMaterial({ color: 0xeab308, transparent: true, opacity: 0.72, side: THREE.DoubleSide, depthWrite: false }),
    new THREE.MeshBasicMaterial({ color: 0xf97316, transparent: true, opacity: 0.72, side: THREE.DoubleSide, depthWrite: false }),
    new THREE.MeshBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.72, side: THREE.DoubleSide, depthWrite: false }),
  ];

  constructor(
    scene: THREE.Scene,
    adapter: LabHostAdapter,
    onSnapshot: (snap: LabUiSnapshot) => void
  ) {
    this.scene = scene;
    this.adapter = adapter;
    this.onSnapshot = onSnapshot;
    this.editStore = new TileEditStore({ persistDrafts: true });

    this.overlayGroup.name = 'lab-mode-overlay';
    this.overlayGroup.visible = false;
    this.overlayGroup.renderOrder = 30;
    this.overlayGroup.add(
      this.bordersGroup,
      this.slopeGroup,
      this.roadHighlightGroup,
      this.areaHighlightGroup,
      this.optimisticOverlayGroup,
      this.ghostGroup,
      this.handlesGroup,
      this.guideGroup
    );

    const ringGeo = new THREE.RingGeometry(0.85, 1.0, 32);
    ringGeo.rotateX(-Math.PI / 2);
    this.brushRingMesh = new THREE.Mesh(
      ringGeo,
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    this.brushRingMesh.visible = false;
    this.overlayGroup.add(this.brushRingMesh);

    const snapGeo = new THREE.RingGeometry(1.4, 2.2, 24);
    snapGeo.rotateX(-Math.PI / 2);
    this.snapRingMesh = new THREE.Mesh(
      snapGeo,
      new THREE.MeshBasicMaterial({
        color: 0xfde047,
        transparent: true,
        opacity: 0.92,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    this.snapRingMesh.visible = false;
    this.overlayGroup.add(this.snapRingMesh);

    this.scene.add(this.overlayGroup);

    this.unsubscribeTileMounted = this.adapter.onTileMounted((mountedKey) => {
      if (this.disposed) return;
      this.clearOptimisticMeshesForTile(mountedKey);
      this.pendingAsyncTileKeys.delete(mountedKey);
      this.sceneCacheDirty = true;
      if (this.active) {
        // Coalesce burst mounts (e.g. 9 tiles streaming in) into a single refresh inside updateCamera
        this.highlightsDirty = true;
        if (this.showSlopeColors) this.slopeOverlayDirty = true;
      }
    });

    this.unsubscribeStore = this.editStore.subscribe((affectedTileKeys, detail) => {
      this.sceneCacheDirty = true;
      if (affectedTileKeys.length > 0) {
        this.applyImmediateEditRebuild(affectedTileKeys, detail);
      }
      if (this.sceneCacheDirty) {
        this.refreshSceneCache(true);
        this.rebuildHighlightsAndHandles();
        if (this.showSlopeColors) {
          this.rebuildSlopeOverlay();
        }
      }
      this.emitSnapshot(true);
    });
  }

  private clearGroup(group: THREE.Group): void {
    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      if (child instanceof THREE.Mesh || child instanceof THREE.Line || child instanceof THREE.LineLoop) {
        if (child.geometry !== this.sharedNodeHandleGeo && child.geometry !== this.sharedMidHandleGeo) {
          child.geometry.dispose();
        }
        if (child instanceof THREE.Mesh && child.material instanceof THREE.MeshBasicMaterial) {
          const isShared =
            child.material === this.matValidGhost ||
            child.material === this.matInvalidGhost ||
            child.material === this.matHoverRoad ||
            child.material === this.matDemolishRoad ||
            child.material === this.matSelectedRoad ||
            child.material === this.matNodeHandle ||
            child.material === this.matNodeSelected ||
            child.material === this.matMidHandle ||
            child.material === this.matAreaPoint ||
            this.slopeMats.includes(child.material);
          if (!isShared) child.material.dispose();
        }
      }
    }
  }

  private setError(msg: string): void {
    this.errorMessage = msg;
    this.errorUntilMs = performance.now() + 4200;
    this.emitSnapshot(true);
  }

  private setStatus(msg: string): void {
    this.statusMessage = msg;
    this.statusUntilMs = performance.now() + 3000;
    this.emitSnapshot(true);
  }

  private sampleTerrainY(x: number, z: number): number {
    return this.adapter.world.sampleRawTerrainHeightAt(x, z) ?? this.adapter.world.heightAt(x, z) ?? this.targetY;
  }

  private clearOptimisticMeshesForTile(tileKey: string): void {
    const list = this.optimisticMeshesByTile.get(tileKey);
    if (!list) return;
    for (const obj of list) {
      this.optimisticOverlayGroup.remove(obj);
      if (obj instanceof THREE.Mesh) obj.geometry.dispose();
    }
    this.optimisticMeshesByTile.delete(tileKey);
  }

  private clearAllOptimisticMeshes(): void {
    this.optimisticMeshesByTile.forEach((_list, key) => this.clearOptimisticMeshesForTile(key));
  }

  private addOptimisticPreviewForPendingTiles(
    pendingKeys: ReadonlyArray<string>,
    detail?: LabStoreChangeDetail
  ): void {
    if (!detail || pendingKeys.length === 0) return;
    const prev = detail.prev;
    const next = detail.next;

    const addMesh = (tileKey: string, mesh: THREE.Mesh) => {
      this.optimisticOverlayGroup.add(mesh);
      let arr = this.optimisticMeshesByTile.get(tileKey);
      if (!arr) {
        arr = [];
        this.optimisticMeshesByTile.set(tileKey, arr);
      }
      arr.push(mesh);
    };

    // Show newly added or modified roads instantly on pending neighbor tiles
    const nextNewIds = new Map((next?.newRoads ?? []).map((r) => [r.id, r]));
    const prevNewIds = new Map((prev?.newRoads ?? []).map((r) => [r.id, r]));
    nextNewIds.forEach((nr, id) => {
      const old = prevNewIds.get(id);
      const changed = !old || old.enabled !== nr.enabled || old.widthM !== nr.widthM || old.points.length !== nr.points.length;
      if (!changed || !nr.enabled) return;
      for (const k of pendingKeys) {
        const geo = this.buildRibbonGeometry(nr.points, nr.widthM, 0.22);
        if (geo) addMesh(k, new THREE.Mesh(geo, this.matOptimisticRoad));
      }
    });

    // Show deleted roads immediately erased on pending neighbor tiles
    const prevDelIds = new Set((prev?.deletedRoadIds ?? []).filter((d) => d.enabled).map((d) => d.osmId));
    for (const d of next?.deletedRoadIds ?? []) {
      if (!d.enabled || prevDelIds.has(d.osmId)) continue;
      const road = this.cachedRoads.find((r) => r.osmId === d.osmId);
      if (!road) continue;
      for (const k of pendingKeys) {
        const geo = this.buildRibbonGeometry(road.points, road.widthM + 0.8, 0.25);
        if (geo) addMesh(k, new THREE.Mesh(geo, this.matOptimisticErase));
      }
    }
  }

  private collectTilesForWorldBounds(
    minX: number,
    maxX: number,
    minZ: number,
    maxZ: number,
    marginM: number,
    out: Set<string>
  ): void {
    const manifest = this.adapter.streamer.getManifest();
    if (!manifest) return;
    const minTile = worldToTileCoords(minX - marginM, minZ - marginM, manifest);
    const maxTile = worldToTileCoords(maxX + marginM, maxZ + marginM, manifest);
    const ix0 = Math.min(minTile.ix, maxTile.ix);
    const ix1 = Math.max(minTile.ix, maxTile.ix);
    const iz0 = Math.min(minTile.iz, maxTile.iz);
    const iz1 = Math.max(minTile.iz, maxTile.iz);
    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iz = iz0; iz <= iz1; iz++) {
        out.add(`${ix}_${iz}`);
      }
    }
  }

  private computeMinimalAffectedTiles(
    fallbackKeys: ReadonlyArray<string>,
    detail?: LabStoreChangeDetail
  ): { tileKeys: string[]; primaryKey: string | null } {
    if (!detail || detail.action === 'load' || detail.action === 'clear' || !detail.tileId) {
      return { tileKeys: Array.from(fallbackKeys), primaryKey: null };
    }
    const manifest = this.adapter.streamer.getManifest();
    if (!manifest) {
      return { tileKeys: Array.from(fallbackKeys), primaryKey: detail.tileId };
    }

    const touched = new Set<string>();
    const ROAD_MARGIN_M = 28;
    const addPoints = (pts: ReadonlyArray<LabWorldPoint>, margin = ROAD_MARGIN_M) => {
      if (pts.length === 0) return;
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.z < minZ) minZ = p.z;
        if (p.z > maxZ) maxZ = p.z;
      }
      this.collectTilesForWorldBounds(minX, maxX, minZ, maxZ, margin, touched);
    };

    const prev = detail.prev;
    const next = detail.next;

    // Diff newRoads
    const prevNew = new Map((prev?.newRoads ?? []).map((r) => [r.id, r]));
    const nextNew = new Map((next?.newRoads ?? []).map((r) => [r.id, r]));
    const allNewIds = new Set([...prevNew.keys(), ...nextNew.keys()]);
    allNewIds.forEach((id) => {
      const a = prevNew.get(id);
      const b = nextNew.get(id);
      if (a && b && JSON.stringify(a) === JSON.stringify(b)) return;
      if (a) addPoints(a.points);
      if (b) addPoints(b.points);
    });

    // Diff deletedRoadIds
    const prevDel = new Map((prev?.deletedRoadIds ?? []).map((d) => [d.osmId, d]));
    const nextDel = new Map((next?.deletedRoadIds ?? []).map((d) => [d.osmId, d]));
    const allDelIds = new Set([...prevDel.keys(), ...nextDel.keys()]);
    allDelIds.forEach((osmId) => {
      const a = prevDel.get(osmId);
      const b = nextDel.get(osmId);
      if (a && b && a.enabled === b.enabled) return;
      const cached = this.cachedRoads.find((r) => r.osmId === osmId);
      if (cached) addPoints(cached.points);
      else return fallbackKeys.forEach((k) => touched.add(k));
    });

    // Diff modifiedRoads
    const prevMod = new Map((prev?.modifiedRoads ?? []).map((m) => [m.osmId, m]));
    const nextMod = new Map((next?.modifiedRoads ?? []).map((m) => [m.osmId, m]));
    const allModIds = new Set([...prevMod.keys(), ...nextMod.keys()]);
    allModIds.forEach((osmId) => {
      const a = prevMod.get(osmId);
      const b = nextMod.get(osmId);
      if (a && b && JSON.stringify(a) === JSON.stringify(b)) return;
      if (a?.changes.points) addPoints(a.changes.points);
      if (b?.changes.points) addPoints(b.changes.points);
      const cached = this.cachedRoads.find((r) => r.osmId === osmId);
      if (cached) addPoints(cached.points);
      else if (!a?.changes.points && !b?.changes.points) {
        fallbackKeys.forEach((k) => touched.add(k));
      }
    });

    // Diff terrainEdits
    const prevTer = new Map((prev?.terrainEdits ?? []).map((t) => [t.id, t]));
    const nextTer = new Map((next?.terrainEdits ?? []).map((t) => [t.id, t]));
    const allTerIds = new Set([...prevTer.keys(), ...nextTer.keys()]);
    const ownerGrid = this.adapter.streamer.getHeightGrid(detail.tileId);
    const ownerCoords = parseTileKey(detail.tileId);
    allTerIds.forEach((id) => {
      const a = prevTer.get(id);
      const b = nextTer.get(id);
      if (a && b && a.enabled === b.enabled) return;
      touched.add(detail.tileId);
      const batch = b ?? a;
      if (batch && ownerGrid && ownerCoords) {
        const n = ownerGrid.samplesPerSide;
        const margin = 2;
        let touchW = false;
        let touchE = false;
        let touchN = false;
        let touchS = false;
        for (let i = 0; i < batch.cells.length; i++) {
          const c = batch.cells[i];
          if (c.col <= margin) touchW = true;
          if (c.col >= n - 1 - margin) touchE = true;
          if (c.row <= margin) touchN = true;
          if (c.row >= n - 1 - margin) touchS = true;
        }
        if (touchW) touched.add(`${ownerCoords.ix - 1}_${ownerCoords.iz}`);
        if (touchE) touched.add(`${ownerCoords.ix + 1}_${ownerCoords.iz}`);
        if (touchN) touched.add(`${ownerCoords.ix}_${ownerCoords.iz - 1}`);
        if (touchS) touched.add(`${ownerCoords.ix}_${ownerCoords.iz + 1}`);
        if (touchW && touchN) touched.add(`${ownerCoords.ix - 1}_${ownerCoords.iz - 1}`);
        if (touchE && touchN) touched.add(`${ownerCoords.ix + 1}_${ownerCoords.iz - 1}`);
        if (touchW && touchS) touched.add(`${ownerCoords.ix - 1}_${ownerCoords.iz + 1}`);
        if (touchE && touchS) touched.add(`${ownerCoords.ix + 1}_${ownerCoords.iz + 1}`);
      }
    });

    if (touched.size === 0) {
      return { tileKeys: [detail.tileId], primaryKey: detail.tileId };
    }
    return { tileKeys: Array.from(touched), primaryKey: detail.tileId };
  }

  private applyImmediateEditRebuild(
    fallbackTileKeys: ReadonlyArray<string>,
    detail?: LabStoreChangeDetail
  ): void {
    const { tileKeys, primaryKey } = this.computeMinimalAffectedTiles(fallbackTileKeys, detail);
    // For discrete user edits (place/move/upgrade/delete/undo/redo), rebuild the primary tile synchronously
    // right inside the same frame so the real road/junction/sidewalk/curb appears immediately with zero wait.
    // Neighbor tiles rebuild asynchronously at high priority with no blank hole + instant optimistic preview.
    const isDiscreteEdit =
      detail !== undefined && (detail.action === 'commit' || detail.action === 'undo' || detail.action === 'redo');
    const syncKeys = isDiscreteEdit && primaryKey ? [primaryKey] : undefined;
    const asyncKeys = isDiscreteEdit && primaryKey ? tileKeys.filter((k) => k !== primaryKey) : tileKeys;

    for (const k of asyncKeys) this.pendingAsyncTileKeys.add(k);
    if (isDiscreteEdit && asyncKeys.length > 0) {
      this.addOptimisticPreviewForPendingTiles(asyncKeys, detail);
    }

    this.adapter.rebuildAffectedTiles(tileKeys, {
      syncKeys,
      priorityKey: primaryKey ?? undefined,
    });
  }

  async enter(initialWorldX: number, initialWorldZ: number): Promise<void> {
    if (this.disposed) return;
    this.active = true;
    this.overlayGroup.visible = true;
    this.adapter.world.setEditStore(this.editStore);

    // Classic road mode is the sole supported mode in Lab Mode

    // Auto-discover server edits + load IndexedDB drafts on first entry
    if (!this.initializedEdits) {
      this.initializedEdits = true;
      const [server, drafts] = await Promise.all([
        discoverAndLoadServerEdits('/maps/aburra'),
        loadAllLabDraftsFromIdb(),
      ]);
      const serverByTile = new Map<string, TileEditFile>();
      for (const f of server.files) {
        serverByTile.set(f.tileId, f);
        this.editStore.loadInitialFile(f, false);
      }
      let keptDrafts = 0;
      for (const d of drafts) {
        const srv = serverByTile.get(d.tileId);
        if (
          srv &&
          computeTileEditHash(d.tileId, new Map([[d.tileId, srv]])) ===
            computeTileEditHash(d.tileId, new Map([[d.tileId, d]]))
        ) {
          void deleteLabDraftFromIdb(d.tileId);
          continue;
        }
        this.editStore.loadInitialFile(d, true);
        keptDrafts++;
      }
      if (server.warnings.length > 0) {
        this.setError(server.warnings[0]);
      } else if (keptDrafts > 0) {
        this.setStatus(`Cargados ${keptDrafts} borrador(es) pendiente(s).`);
      }
    }

    // Baked offline Google Open Buildings 2.5D heights are active by default directly from map packs
    this.heights25dDataset = this.adapter.world.getBuildingHeights25dDataset();
    this.heights25dLoaded = true;
    this.heights25dLoading = false;
    this.heights25dEnabled = this.adapter.world.getUse25DBuildingHeights();

    const manifest = this.adapter.streamer.getManifest();
    this.targetX = initialWorldX;
    this.targetZ = initialWorldZ;
    this.targetY = this.sampleTerrainY(initialWorldX, initialWorldZ);
    this.cameraYOffsetM = 0;
    this.distance = 175;
    this.pitch = 0.78;
    this.topDown = false;
    if (manifest) {
      this.activeTileKey = worldToTileCoords(this.targetX, this.targetZ, manifest).key;
    }

    this.refreshSceneCache(true);
    this.rebuildTileBorders();
    this.rebuildHighlightsAndHandles();
    if (this.showSlopeColors) this.rebuildSlopeOverlay();
    this.emitSnapshot(true);
  }

  exit(): void {
    this.active = false;
    this.overlayGroup.visible = false;
    this.keysHeld.clear();
    this.buildPoints = [];
    this.freehandRaw = [];
    this.connectStartPoint = null;
    this.pointerMode = 'none';
    this.clearGroup(this.ghostGroup);
    this.clearGroup(this.guideGroup);
    this.clearGroup(this.handlesGroup);
    this.clearGroup(this.roadHighlightGroup);
    this.clearAllOptimisticMeshes();
    this.pendingAsyncTileKeys.clear();
    this.brushRingMesh.visible = false;
    this.snapRingMesh.visible = false;
    // Restore visibility and turn off debug overlays on exit
    if (this.showPlantaUnificada) {
      this.showPlantaUnificada = false;
      this.adapter.world.setShowPlantaUnificada(false);
    }
    if (this.savedCameraNear !== null) {
      const cam = this.adapter.getActiveCamera();
      if (cam instanceof THREE.PerspectiveCamera) {
        cam.near = this.savedCameraNear;
        cam.updateProjectionMatrix();
      }
      this.savedCameraNear = null;
    }
    this.cameraYOffsetM = 0;
    this.adapter.setBuildingsVisible(true);
    this.adapter.setTreesVisible(true);
    this.adapter.world.setUse25DBuildingHeights(true, undefined, false);
    this.adapter.world.setBuildingHeights25dDataset(null);
    this.buildingsVisible = true;
    this.treesVisible = true;
    this.emitSnapshot(true);
  }

  isActive(): boolean {
    return this.active;
  }

  getCameraTarget(): { x: number; z: number; y: number } {
    return { x: this.targetX, z: this.targetZ, y: this.targetY };
  }

  /**
   * Captures a high-contrast annotated PNG of the current Lab Mode view with all
   * visible road metadata, centerlines, junctions, conflicts, and a code dump footer.
   */
  captureDiagnosticScreenshot(mode: LabCaptureMode = 'all'): LabDiagnosticCaptureResult | null {
    const cam = this.adapter.getActiveCamera();
    if (!(cam instanceof THREE.PerspectiveCamera)) {
      this.setError('No hay cámara activa para capturar.');
      return null;
    }
    const prevGhostVis = this.ghostGroup.visible;
    const prevGuideVis = this.guideGroup.visible;
    const prevHandlesVis = this.handlesGroup.visible;
    const prevSnapVis = this.snapRingMesh.visible;
    const prevBrushVis = this.brushRingMesh.visible;
    this.ghostGroup.visible = false;
    this.guideGroup.visible = false;
    this.handlesGroup.visible = false;
    this.snapRingMesh.visible = false;
    this.brushRingMesh.visible = false;

    let webglCanvas: HTMLCanvasElement | null = null;
    try {
      webglCanvas = this.adapter.renderDiagnosticFrame ? this.adapter.renderDiagnosticFrame() : null;
    } finally {
      this.ghostGroup.visible = prevGhostVis;
      this.guideGroup.visible = prevGuideVis;
      this.handlesGroup.visible = prevHandlesVis;
      this.snapRingMesh.visible = prevSnapVis;
      this.brushRingMesh.visible = prevBrushVis;
    }

    if (!webglCanvas) {
      this.setError('No se pudo leer el canvas 3D para la captura.');
      return null;
    }

    const diag = this.adapter.world.getLabDiagnosticSnapshot();
    const files = this.editStore.getAllFiles();
    let newCnt = 0;
    let modCnt = 0;
    let delCnt = 0;
    for (const f of files) {
      newCnt += f.newRoads.filter((r) => r.enabled).length;
      modCnt += f.modifiedRoads.length;
      delCnt += f.deletedRoadIds.length;
    }
    const editSummaryLine = `edits={new:${newCnt},mod:${modCnt},del:${delCnt},tiles:${files.length}}`;

    const manifest = this.adapter.streamer.getManifest();
    const targetLatLng = manifest ? worldXZToLatLng(this.targetX, this.targetZ, manifest.origin) : null;
    const googleMapsUrl =
      targetLatLng
        ? buildGoogleMapsSatelliteUrl(
            targetLatLng.lat,
            targetLatLng.lng,
            computeSatelliteZoomForSpanM(Math.max(80, this.distance * 1.4), targetLatLng.lat)
          )
        : null;

    try {
      const manifest = this.adapter.streamer.getManifest();
      const center = manifest ? tileKeyToCenterWorld(this.activeTileKey, manifest) : null;
      const perspTileBoundsXZ =
        manifest && center
          ? {
              minX: center.centerX - manifest.tileSize * 0.5,
              maxX: center.centerX + manifest.tileSize * 0.5,
              minZ: center.centerZ - manifest.tileSize * 0.5,
              maxZ: center.centerZ + manifest.tileSize * 0.5,
            }
          : null;
      const seamSummaryNearTarget =
        this.distance <= 35
          ? this.adapter.world.getSidewalkSeamSummaryNear(this.targetX, this.targetZ, 3.0)
          : null;
      const res = renderLabDiagnosticCapture({
        webglCanvas,
        camera: cam,
        roads: diag.roads,
        junctionDebugs: diag.junctionDebugs,
        junctionSummaries: diag.junctionSummaries,
        bridgeInfosByOsmId: diag.bridgeInfosByOsmId,
        activeTileKey: this.activeTileKey,
        roadMode: this.adapter.getRoadMode(),
        selectedRoadOsmId: this.selectedRoadOsmId,
        cameraTarget: { x: this.targetX, y: this.targetY, z: this.targetZ },
        cameraDistance: this.distance,
        cameraYaw: this.yaw,
        cameraPitch: this.pitch,
        editSummaryLine,
        sampleRawTerrainY: (x, z) => this.adapter.world.sampleRawTerrainHeightAt(x, z) ?? this.sampleTerrainY(x, z),
        sampleGradedTerrainY: (x, z) => this.adapter.world.heightAt(x, z),
        viewKind: 'perspective',
        centerLatLng: targetLatLng,
        googleMapsUrl,
        tileBoundsXZ: perspTileBoundsXZ,
        loadedNearTiles: diag.loadedNearTiles,
        dtmAvailable: diag.dtmAvailable,
        seamSummaryNearTarget,
        captureMode: mode,
        tunnelDiagnostics: diag.tunnelDiagnostics,
        depressedRoadOsmIds: diag.depressedRoadOsmIds,
      });
      this.setStatus(
        mode === 'tunnels'
          ? `Captura túneles y deprimidos lista: ${res.visibleRoadCount} vías subterráneas/deprimidas, ${res.junctionCount} cruces, ${res.conflictCount} conflictos.`
          : `Captura lista: ${res.visibleRoadCount} vías, ${res.junctionCount} cruces, ${res.conflictCount} conflictos.`
      );
      return res;
    } catch (err) {
      this.setError(err instanceof Error ? err.message : 'Error generando la captura.');
      return null;
    }
  }

  /**
   * Captures a north-up orthographic zenital PNG framed on the active tile with full
   * diagnostic overlays plus a direct Google Maps satellite-view link (no API key needed).
   */
  captureZenitalScreenshot(): LabDiagnosticCaptureResult | null {
    const manifest = this.adapter.streamer.getManifest();
    if (!manifest) {
      this.setError('Manifiesto aún no cargado para la captura cenital.');
      return null;
    }
    const center = tileKeyToCenterWorld(this.activeTileKey, manifest);
    if (!center) {
      this.setError(`No se pudo determinar el centro del tile ${this.activeTileKey}.`);
      return null;
    }
    if (!this.adapter.renderZenitalDiagnosticFrame) {
      this.setError('La captura cenital no está disponible en esta vista.');
      return null;
    }

    const tileSize = manifest.tileSize;
    const spanM = tileSize * 1.12;
    const centerY = this.sampleTerrainY(center.centerX, center.centerZ);
    const tileBoundsXZ = {
      minX: center.centerX - tileSize * 0.5,
      maxX: center.centerX + tileSize * 0.5,
      minZ: center.centerZ - tileSize * 0.5,
      maxZ: center.centerZ + tileSize * 0.5,
    };

    const prevGhostVis = this.ghostGroup.visible;
    const prevGuideVis = this.guideGroup.visible;
    const prevHandlesVis = this.handlesGroup.visible;
    const prevSnapVis = this.snapRingMesh.visible;
    const prevBrushVis = this.brushRingMesh.visible;
    const prevBordersVis = this.bordersGroup.visible;
    this.ghostGroup.visible = false;
    this.guideGroup.visible = false;
    this.handlesGroup.visible = false;
    this.snapRingMesh.visible = false;
    this.brushRingMesh.visible = false;
    this.bordersGroup.visible = false;

    let frame: { canvas: HTMLCanvasElement; camera: THREE.OrthographicCamera } | null = null;
    try {
      frame = this.adapter.renderZenitalDiagnosticFrame(center.centerX, centerY, center.centerZ, spanM, 1280);
    } finally {
      this.ghostGroup.visible = prevGhostVis;
      this.guideGroup.visible = prevGuideVis;
      this.handlesGroup.visible = prevHandlesVis;
      this.snapRingMesh.visible = prevSnapVis;
      this.brushRingMesh.visible = prevBrushVis;
      this.bordersGroup.visible = prevBordersVis;
    }

    if (!frame) {
      this.setError('No se pudo renderizar la vista cenital.');
      return null;
    }

    const diag = this.adapter.world.getLabDiagnosticSnapshot();
    const files = this.editStore.getAllFiles();
    let newCnt = 0;
    let modCnt = 0;
    let delCnt = 0;
    for (const f of files) {
      newCnt += f.newRoads.filter((r) => r.enabled).length;
      modCnt += f.modifiedRoads.length;
      delCnt += f.deletedRoadIds.length;
    }
    const editSummaryLine = `edits={new:${newCnt},mod:${modCnt},del:${delCnt},tiles:${files.length}}`;
    const centerLatLng = worldXZToLatLng(center.centerX, center.centerZ, manifest.origin);
    const zoom = computeSatelliteZoomForSpanM(spanM, centerLatLng.lat, 820);
    const googleMapsUrl = buildGoogleMapsSatelliteUrl(centerLatLng.lat, centerLatLng.lng, zoom);

    try {
      const res = renderLabDiagnosticCapture({
        webglCanvas: frame.canvas,
        camera: frame.camera,
        roads: diag.roads,
        junctionDebugs: diag.junctionDebugs,
        junctionSummaries: diag.junctionSummaries,
        bridgeInfosByOsmId: diag.bridgeInfosByOsmId,
        activeTileKey: this.activeTileKey,
        roadMode: this.adapter.getRoadMode(),
        selectedRoadOsmId: this.selectedRoadOsmId,
        cameraTarget: { x: center.centerX, y: centerY, z: center.centerZ },
        cameraDistance: spanM,
        cameraYaw: 0,
        cameraPitch: Math.PI * 0.5,
        editSummaryLine,
        sampleRawTerrainY: (x, z) => this.adapter.world.sampleRawTerrainHeightAt(x, z) ?? this.sampleTerrainY(x, z),
        sampleGradedTerrainY: (x, z) => this.adapter.world.heightAt(x, z),
        viewKind: 'zenital',
        centerLatLng,
        googleMapsUrl,
        tileBoundsXZ,
        maxFullLabels: 28,
        loadedNearTiles: diag.loadedNearTiles,
        dtmAvailable: diag.dtmAvailable,
      });
      this.setStatus(
        `Cenital ${this.activeTileKey}: ${res.visibleRoadCount} vías, ${res.junctionCount} cruces, ${res.conflictCount} conflictos.`
      );
      return res;
    } catch (err) {
      this.setError(err instanceof Error ? err.message : 'Error generando la captura cenital.');
      return null;
    }
  }

  /** Called once per frame by GameEngine when Lab Mode is active. */
  updateCamera(camera: THREE.PerspectiveCamera, dt: number): void {
    if (!this.active) return;

    const safeDt = Math.min(0.08, Math.max(0.001, dt));
    const panSpeed = computeLabPanSpeed(this.distance, safeDt);
    const vertSpeed = computeLabVerticalSpeed(this.distance, safeDt);
    const rotSpeed = 1.65 * safeDt;

    if (this.keysHeld.has('KeyQ')) this.yaw += rotSpeed;
    if (this.keysHeld.has('KeyE')) this.yaw -= rotSpeed;

    let yOffsetChanged = false;
    if (this.keysHeld.has('KeyR')) {
      const next = clampLabCameraYOffset(this.cameraYOffsetM + vertSpeed);
      if (next !== this.cameraYOffsetM) {
        this.cameraYOffsetM = next;
        yOffsetChanged = true;
      }
    }
    if (this.keysHeld.has('KeyF')) {
      const next = clampLabCameraYOffset(this.cameraYOffsetM - vertSpeed);
      if (next !== this.cameraYOffsetM) {
        this.cameraYOffsetM = next;
        yOffsetChanged = true;
      }
    }

    const fwdX = -Math.sin(this.yaw);
    const fwdZ = -Math.cos(this.yaw);
    const rightX = Math.cos(this.yaw);
    const rightZ = -Math.sin(this.yaw);
    let moved = false;
    if (this.keysHeld.has('KeyW') || this.keysHeld.has('ArrowUp')) {
      this.targetX += fwdX * panSpeed;
      this.targetZ += fwdZ * panSpeed;
      moved = true;
    }
    if (this.keysHeld.has('KeyS') || this.keysHeld.has('ArrowDown')) {
      this.targetX -= fwdX * panSpeed;
      this.targetZ -= fwdZ * panSpeed;
      moved = true;
    }
    if (this.keysHeld.has('KeyD') || this.keysHeld.has('ArrowRight')) {
      this.targetX += rightX * panSpeed;
      this.targetZ += rightZ * panSpeed;
      moved = true;
    }
    if (this.keysHeld.has('KeyA') || this.keysHeld.has('ArrowLeft')) {
      this.targetX -= rightX * panSpeed;
      this.targetZ -= rightZ * panSpeed;
      moved = true;
    }

    if (moved) {
      this.syncActiveTileFromTarget();
    }

    const groundY = this.sampleTerrainY(this.targetX, this.targetZ);
    const desiredTargetY = groundY + this.cameraYOffsetM;
    this.targetY += (desiredTargetY - this.targetY) * Math.min(1, safeDt * 6);

    if (this.savedCameraNear === null) {
      this.savedCameraNear = Number.isFinite(camera.near) && camera.near > 0 ? camera.near : LAB_DEFAULT_CAMERA_NEAR;
    }
    const desiredNear = computeLabCameraNear(this.distance);
    if (Math.abs(camera.near - desiredNear) > 1e-4) {
      camera.near = desiredNear;
      camera.updateProjectionMatrix();
    }

    const cosP = Math.cos(this.pitch);
    const camX = this.targetX + Math.sin(this.yaw) * cosP * this.distance;
    const camZ = this.targetZ + Math.cos(this.yaw) * cosP * this.distance;
    const camY = this.targetY + Math.sin(this.pitch) * this.distance;

    camera.position.set(camX, camY, camZ);
    camera.lookAt(this.targetX, this.targetY, this.targetZ);
    camera.updateMatrixWorld();

    if (yOffsetChanged) {
      this.emitSnapshot(false);
    }

    const now = performance.now();
    if (this.errorMessage && now > this.errorUntilMs) {
      this.errorMessage = null;
      this.emitSnapshot(true);
    }
    if (this.statusMessage && now > this.statusUntilMs) {
      this.statusMessage = null;
      this.emitSnapshot(true);
    }
    if (this.sceneCacheDirty && now - this.lastCacheRefreshMs > 250) {
      this.refreshSceneCache(false);
      if (this.highlightsDirty) {
        this.highlightsDirty = false;
        this.rebuildHighlightsAndHandles();
      }
      if (this.slopeOverlayDirty && this.showSlopeColors) {
        this.slopeOverlayDirty = false;
        this.rebuildSlopeOverlay();
      }
    }
    if (this.pendingPointerMove) {
      const pm = this.pendingPointerMove;
      this.pendingPointerMove = null;
      this.processPointerMoveWork(pm.clientX, pm.clientY, pm.shiftKey);
    }
  }

  private syncActiveTileFromTarget(): void {
    const manifest = this.adapter.streamer.getManifest();
    if (!manifest) return;
    const nextKey = worldToTileCoords(this.targetX, this.targetZ, manifest).key;
    if (nextKey !== this.activeTileKey) {
      this.activeTileKey = nextKey;
      this.rebuildTileBorders();
      if (this.showSlopeColors) this.rebuildSlopeOverlay();
      this.emitSnapshot(false);
    }
  }

  private refreshSceneCache(force: boolean): void {
    const now = performance.now();
    if (!force && now - this.lastCacheRefreshMs < 250) return;
    this.lastCacheRefreshMs = now;
    this.sceneCacheDirty = false;
    const snap = this.adapter.world.getLabSceneSnapshot();
    this.cachedRoads = snap.roads;
    this.cachedBuildings = snap.buildings;
    const areaTiles: Array<{ tileKey: string; tile: TileData }> = [];
    for (let i = 0; i < snap.nearTileKeys.length; i++) {
      const tk = snap.nearTileKeys[i];
      const tile = this.adapter.streamer.getTile(tk);
      if (tile) areaTiles.push({ tileKey: tk, tile });
    }
    this.cachedAreaIndex = buildLabAreaIndex(areaTiles, {
      heights25d: this.heights25dDataset,
      use25D: this.heights25dEnabled && this.heights25dLoaded,
    });
  }

  private getSelectedRoad(): LabWorldRoad | null {
    if (this.selectedRoadOsmId === null) return null;
    return this.cachedRoads.find((r) => r.osmId === this.selectedRoadOsmId) ?? null;
  }

  // ---------------------------------------------------------------------------
  // UI Actions
  // ---------------------------------------------------------------------------

  setTool(tool: LabToolId): void {
    this.tool = tool;
    this.buildPoints = [];
    this.freehandRaw = [];
    this.connectStartPoint = null;
    this.lastMetrics = null;
    this.clearGroup(this.ghostGroup);
    this.clearGroup(this.guideGroup);
    this.brushRingMesh.visible = tool === 'terrain';
    this.snapRingMesh.visible = false;
    this.rebuildHighlightsAndHandles();
    this.emitSnapshot(true);
  }

  setRoadClass(cls: RoadClassId): void {
    this.roadClass = cls;
    const preset = getRoadPreset(cls);
    this.buildCustomWidthM = null;
    this.buildSidewalkLeft = preset.sidewalkDefault;
    this.buildSidewalkRight = preset.sidewalkDefault;
    if (this.tool !== 'build') {
      this.tool = 'build';
    }
    this.updateGhostPreview();
    this.emitSnapshot(true);
  }

  getBuildEffectiveWidthM(): number {
    return this.buildCustomWidthM ?? getRoadPreset(this.roadClass).widthM;
  }

  setBuildCustomWidth(widthM: number | null): void {
    if (widthM === null) {
      this.buildCustomWidthM = null;
    } else {
      this.buildCustomWidthM = Math.max(2.5, Math.min(24, Math.round(widthM * 2) / 2));
    }
    this.updateGhostPreview();
    this.emitSnapshot(true);
  }

  setBuildSidewalkLeft(val: boolean): void {
    this.buildSidewalkLeft = val;
    this.emitSnapshot(true);
  }

  setBuildSidewalkRight(val: boolean): void {
    this.buildSidewalkRight = val;
    this.emitSnapshot(true);
  }

  setBuildOneway(val: -1 | 0 | 1): void {
    this.buildOneway = val;
    this.emitSnapshot(true);
  }

  setBuildElevationMode(mode: LabElevationMode): void {
    this.buildElevationMode = mode;
    this.updateGhostPreview();
    this.emitSnapshot(true);
  }

  setDemolishScope(scope: LabDemolishScope): void {
    this.demolishScope = scope;
    this.hoveredSegment = null;
    this.rebuildHighlightsAndHandles();
    this.emitSnapshot(true);
  }

  exportAllTileFiles(): ExportedTileFileEntry[] {
    return this.editStore.exportAllTileFiles();
  }

  setDrawMode(mode: LabDrawMode): void {
    this.drawMode = mode;
    this.buildPoints = [];
    this.freehandRaw = [];
    this.clearGroup(this.ghostGroup);
    this.clearGroup(this.guideGroup);
    this.lastMetrics = null;
    this.emitSnapshot(true);
  }

  adjustElevationOffset(deltaM: number): void {
    this.elevationOffsetM = Math.max(0, Math.min(40, Math.round(this.elevationOffsetM + deltaM)));
    this.updateGhostPreview();
    this.emitSnapshot(true);
  }

  toggleSnapToRoads(): void {
    this.snapToRoads = !this.snapToRoads;
    this.emitSnapshot(true);
  }

  toggleSnapAngles15(): void {
    this.snapAngles15 = !this.snapAngles15;
    this.emitSnapshot(true);
  }

  toggleSnapGuides(): void {
    this.snapGuides = !this.snapGuides;
    this.emitSnapshot(true);
  }

  toggleTopDown(): void {
    if (!this.topDown) {
      this.savedPitchBeforeTopDown = this.pitch;
      this.pitch = 1.49;
      this.topDown = true;
    } else {
      this.pitch = this.savedPitchBeforeTopDown;
      this.topDown = false;
    }
    this.emitSnapshot(true);
  }

  adjustCameraYOffset(deltaM: number): void {
    const next = clampLabCameraYOffset(this.cameraYOffsetM + deltaM);
    if (next === this.cameraYOffsetM) return;
    this.cameraYOffsetM = next;
    this.emitSnapshot(true);
  }

  resetCameraYOffset(): void {
    if (this.cameraYOffsetM === 0) return;
    this.cameraYOffsetM = 0;
    this.emitSnapshot(true);
  }

  toggleBuildingsVisible(): void {
    this.buildingsVisible = !this.buildingsVisible;
    this.adapter.setBuildingsVisible(this.buildingsVisible);
    this.emitSnapshot(true);
  }

  toggleBuildingHeights25d(): void {
    const next = !this.heights25dEnabled;
    this.heights25dEnabled = next;
    this.adapter.world.setUse25DBuildingHeights(next, this.activeTileKey, true);
    this.refreshSceneCache(true);
    this.setStatus(
      next
        ? `Alturas 2.5D bakeadas (${BUILDING_HEIGHTS_25D_YEAR}) activadas.`
        : 'Alturas originales de OpenStreetMap (guardadas en el tile) restauradas.'
    );
    this.emitSnapshot(true);
  }

  toggleTreesVisible(): void {
    this.treesVisible = !this.treesVisible;
    this.adapter.setTreesVisible(this.treesVisible);
    this.emitSnapshot(true);
  }

  toggleTileBorders(): void {
    this.showTileBorders = !this.showTileBorders;
    this.bordersGroup.visible = this.showTileBorders;
    if (this.showTileBorders) this.rebuildTileBorders();
    this.emitSnapshot(true);
  }

  toggleSlopeColors(): void {
    this.showSlopeColors = !this.showSlopeColors;
    this.slopeGroup.visible = this.showSlopeColors;
    if (this.showSlopeColors) this.rebuildSlopeOverlay();
    this.emitSnapshot(true);
  }

  toggleAreaLabels(): void {
    this.showAreaLabels = !this.showAreaLabels;
    if (!this.showAreaLabels) {
      this.clearAreaHover();
    }
    this.emitSnapshot(true);
  }

  subscribeAreaCursor(listener: (pos: { x: number; y: number } | null) => void): () => void {
    this.areaCursorListeners.add(listener);
    listener(this.hoveredAreaCursor);
    return () => {
      this.areaCursorListeners.delete(listener);
    };
  }

  private emitAreaCursor(pos: { x: number; y: number } | null): void {
    this.hoveredAreaCursor = pos;
    this.areaCursorListeners.forEach((fn) => fn(pos));
  }

  clearAreaHover(): void {
    const hadArea = this.hoveredArea !== null;
    this.hoveredArea = null;
    this.emitAreaCursor(null);
    this.clearGroup(this.areaHighlightGroup);
    if (hadArea) {
      this.emitSnapshot(false);
    }
  }

  getAreaAtWorldXZ(wx: number, wz: number): LabHoveredAreaInfo | null {
    return findHoveredLabArea(wx, wz, this.cachedAreaIndex);
  }

  getLoadedTile(tileKey: string): TileData | null {
    return this.adapter.streamer.getTile(tileKey);
  }

  getLoadedHeightGrid(tileKey: string) {
    return this.adapter.streamer.getHeightGrid(tileKey);
  }

  getBuildingHeights25dDataset(): BuildingHeights25dDataset | null {
    return this.heights25dDataset;
  }

  isUsing25dHeights(): boolean {
    return this.heights25dEnabled && this.heights25dLoaded;
  }

  private rebuildAreaHighlight(): void {
    this.clearGroup(this.areaHighlightGroup);
    const area = this.hoveredArea;
    if (!area || !this.showAreaLabels) return;

    this.matAreaOutline.color.set(area.accentColor);
    this.matAreaPoint.color.set(area.accentColor);

    if (area.outlineXZ && area.outlineXZ.length >= 6) {
      const n = area.outlineXZ.length >> 1;
      const verts = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        const x = area.outlineXZ[i * 2];
        const z = area.outlineXZ[i * 2 + 1];
        const y = this.sampleTerrainY(x, z) + 0.75;
        verts[i * 3] = x;
        verts[i * 3 + 1] = y;
        verts[i * 3 + 2] = z;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
      const loop = new THREE.LineLoop(geo, this.matAreaOutline);
      loop.renderOrder = 36;
      this.areaHighlightGroup.add(loop);
    } else if (area.pointRadiusM && area.pointRadiusM > 0) {
      const r = Math.max(3, area.pointRadiusM);
      const geo = new THREE.RingGeometry(Math.max(1, r - 0.9), r, 28);
      geo.rotateX(-Math.PI / 2);
      const ring = new THREE.Mesh(geo, this.matAreaPoint);
      ring.position.set(area.centerX, this.sampleTerrainY(area.centerX, area.centerZ) + 0.85, area.centerZ);
      ring.renderOrder = 36;
      this.areaHighlightGroup.add(ring);
    }
  }

  setTerrainBrushMode(mode: LabTerrainBrushMode): void {
    this.terrainBrushMode = mode;
    this.emitSnapshot(true);
  }

  setTerrainBrushRadius(r: number): void {
    this.terrainBrushRadiusM = Math.max(8, Math.min(80, r));
    this.brushRingMesh.scale.set(this.terrainBrushRadiusM, 1, this.terrainBrushRadiusM);
    this.emitSnapshot(true);
  }

  setTerrainBrushStrength(s: number): void {
    this.terrainBrushStrength = Math.max(0.2, Math.min(6, s));
    this.emitSnapshot(true);
  }

  async jumpToTile(tileKey: string): Promise<boolean> {
    const manifest = this.adapter.streamer.getManifest();
    if (!manifest) {
      this.setError('Manifiesto aún no cargado.');
      return false;
    }
    const parsed = parseTileKey(tileKey);
    if (!parsed) {
      this.setError('ID de tile inválido. Usa formato "22_40".');
      return false;
    }
    const isInRect =
      parsed.ix >= -4 &&
      parsed.ix < manifest.cols + 4 &&
      parsed.iz >= -4 &&
      parsed.iz < manifest.rows + 4;
    const isSyntheticAllowed = this.adapter.streamer.isFillEmptyTilesEnabled() && isInRect;
    if (!manifest.tiles[tileKey] && !isSyntheticAllowed) {
      this.setError(`El tile ${tileKey} no existe en el mapa cargado.`);
      return false;
    }
    this.loadingTile = true;
    this.emitSnapshot(true);
    try {
      const center = tileKeyToCenterWorld(tileKey, manifest);
      if (center) {
        this.targetX = center.centerX;
        this.targetZ = center.centerZ;
      }
      const res = await this.adapter.focusAndLoadTileWithNeighbors(tileKey);
      if (res) {
        this.targetX = res.centerX;
        this.targetZ = res.centerZ;
        this.targetY = res.centerY;
        this.cameraYOffsetM = 0;
      }
      this.activeTileKey = tileKey;
      this.selectedRoadOsmId = null;
      this.selectedNodeIndex = null;
      this.rebuildTileBorders();
      this.refreshSceneCache(true);
      this.rebuildHighlightsAndHandles();
      if (this.showSlopeColors) this.rebuildSlopeOverlay();
      this.setStatus(`Tile ${tileKey} y sus 8 vecinos cargados.`);
      return true;
    } catch {
      this.setError(`Error cargando el tile ${tileKey}.`);
      return false;
    } finally {
      this.loadingTile = false;
      this.emitSnapshot(true);
    }
  }

  /** Teleports directly to a geographic coordinate (e.g. Sabaneta, Belén y Guayabal) and loads its tile + neighbors. */
  async jumpToLatLng(lat: number, lng: number, label?: string): Promise<boolean> {
    const manifest = this.adapter.streamer.getManifest();
    if (!manifest) {
      this.setError('Manifiesto aún no cargado.');
      return false;
    }
    const { x, z } = latLngToWorldXZ(lat, lng, manifest.origin);
    const tileCoords = worldToTileCoords(x, z, manifest);
    const isInRect =
      tileCoords.ix >= -4 &&
      tileCoords.ix < manifest.cols + 4 &&
      tileCoords.iz >= -4 &&
      tileCoords.iz < manifest.rows + 4;
    const isSyntheticAllowed = this.adapter.streamer.isFillEmptyTilesEnabled() && isInRect;
    if (!manifest.tiles[tileCoords.key] && !isSyntheticAllowed) {
      this.setError(`${label ?? 'El punto'} cae fuera de los tiles cargados (${tileCoords.key}).`);
      return false;
    }
    const ok = await this.jumpToTile(tileCoords.key);
    if (ok) {
      this.targetX = x;
      this.targetZ = z;
      this.targetY = this.sampleTerrainY(x, z);
      this.setStatus(`Teletransportado a ${label ?? tileCoords.key} (tile ${tileCoords.key}).`);
      this.emitSnapshot(true);
    }
    return ok;
  }

  auditCurrentTile(): void {
    const res = this.adapter.auditTileForLab(this.activeTileKey);
    this.auditSummary = res;
    this.setStatus(
      res.total === 0
        ? `Tile ${this.activeTileKey}: sin incidencias detectadas.`
        : `Tile ${this.activeTileKey}: ${res.total} incidencia(s) marcadas en 3D.`
    );
    this.emitSnapshot(true);
  }

  clearAuditOverlay(): void {
    this.auditSummary = null;
    this.adapter.setShowInvariantColors(false);
    this.emitSnapshot(true);
  }

  toggleShowPlantaUnificada(): void {
    const next = !this.showPlantaUnificada;
    this.showPlantaUnificada = next;
    this.adapter.world.setShowPlantaUnificada(next);
    this.setStatus(next ? 'Contorno de planta unificada visible por capa.' : 'Contorno de planta unificada oculto.');
    this.emitSnapshot(true);
  }

  undo(): void {
    const msg = this.editStore.undo();
    this.setStatus(msg ? `Deshecho: ${msg}` : 'Nada para deshacer.');
  }

  redo(): void {
    const msg = this.editStore.redo();
    this.setStatus(msg ? `Rehecho: ${msg}` : 'Nada para rehacer.');
  }

  clearAllDrafts(): void {
    this.editStore.clearAll();
    this.selectedRoadOsmId = null;
    this.selectedNodeIndex = null;
    this.buildPoints = [];
    this.connectStartPoint = null;
    this.freehandRaw = [];
    this.clearAllOptimisticMeshes();
    this.pendingAsyncTileKeys.clear();
    this.clearGroup(this.ghostGroup);
    this.clearGroup(this.guideGroup);
    this.rebuildHighlightsAndHandles();
    this.setStatus('Todos los borradores locales fueron reiniciados.');
  }

  selectRoadById(osmId: number | null): void {
    this.selectedRoadOsmId = osmId;
    this.selectedNodeIndex = null;
    this.selectedSegmentRange = null;
    this.editSegmentOnly = true;
    this.rebuildHighlightsAndHandles();
    this.emitSnapshot(true);
  }

  setEditSegmentOnly(onlySegment: boolean): void {
    this.editSegmentOnly = onlySegment;
    this.rebuildHighlightsAndHandles();
    this.emitSnapshot(true);
  }

  private getActiveSelectedSegment(road: LabWorldRoad): ModularRoadSegment | null {
    if (!this.editSegmentOnly || !this.selectedSegmentRange || !this.selectedSegmentRange.isPartial) return null;
    const lastIdx = road.points.length - 1;
    const startIdx = Math.max(0, Math.min(this.selectedSegmentRange.startIdx, lastIdx - 1));
    const endIdx = Math.max(startIdx + 1, Math.min(this.selectedSegmentRange.endIdx, lastIdx));
    if (startIdx === 0 && endIdx === lastIdx) return null;
    return {
      road,
      startIdx,
      endIdx,
      segIdx: startIdx,
      points: road.points.slice(startIdx, endIdx + 1).map((p) => ({ ...p })),
      before: startIdx > 0 ? road.points.slice(0, startIdx + 1).map((p) => ({ ...p })) : null,
      after: endIdx < lastIdx ? road.points.slice(endIdx).map((p) => ({ ...p })) : null,
      isPartial: true,
      lengthM: this.selectedSegmentRange.lengthM,
    };
  }

  upgradeSelectedRoad(patch: {
    roadClass?: RoadClassId;
    widthM?: number;
    sidewalkLeft?: boolean;
    sidewalkRight?: boolean;
    bridge?: boolean;
    tunnel?: boolean;
  }): void {
    const road = this.getSelectedRoad();
    if (!road) return;
    const parts: string[] = [];
    if (patch.roadClass !== undefined) parts.push(`tipo=${getRoadPreset(patch.roadClass).label}`);
    if (patch.widthM !== undefined) parts.push(`ancho=${patch.widthM.toFixed(1)} m`);
    if (patch.sidewalkLeft !== undefined) parts.push(`andén izq=${patch.sidewalkLeft ? 'sí' : 'no'}`);
    if (patch.sidewalkRight !== undefined) parts.push(`andén der=${patch.sidewalkRight ? 'sí' : 'no'}`);
    if (patch.bridge !== undefined) parts.push(`puente=${patch.bridge ? 'sí' : 'no'}`);

    const seg = this.getActiveSelectedSegment(road);
    if (seg) {
      // Split out only the selected modular block atomically in 1 undo step
      const ops: Array<
        | { kind: 'add'; road: Parameters<TileEditStore['addNewRoad']>[1] }
        | { kind: 'modify'; osmId: number; label: string; changes: Record<string, unknown>; summary: string }
      > = [];
      const baseProps = {
        roadClass: road.roadClass,
        widthM: road.widthM,
        oneway: road.oneway,
        name: road.name,
        bridge: road.bridge,
        tunnel: false,
        layer: road.layer < 0 ? 0 : road.layer,
        sidewalkLeft: road.sidewalkLeft,
        sidewalkRight: road.sidewalkRight,
      };
      const patchedProps = {
        ...baseProps,
        ...patch,
        tunnel: false,
        layer: patch.bridge === true ? 1 : patch.bridge === false ? 0 : baseProps.layer,
      };
      const summary = `Tramo de ${road.label}: ${parts.join(', ')}`;
      if (seg.before && seg.after) {
        ops.push({ kind: 'modify', osmId: road.osmId, label: road.label, changes: { points: seg.before }, summary: `Vía ${road.label}: tramo inicial` });
        ops.push({ kind: 'add', road: { ...patchedProps, points: seg.points, summary } });
        ops.push({ kind: 'add', road: { ...baseProps, points: seg.after, summary: `Vía ${road.label}: tramo final` } });
        const { createdIds } = this.editStore.commitTileOps(road.tileKey, ops, summary);
        if (createdIds[0]) {
          this.selectedRoadOsmId = createdIds[0].numericId;
          this.selectedSegmentRange = null;
        }
      } else if (seg.before) {
        ops.push({ kind: 'modify', osmId: road.osmId, label: road.label, changes: { points: seg.before }, summary: `Vía ${road.label}: tramo conservado` });
        ops.push({ kind: 'add', road: { ...patchedProps, points: seg.points, summary } });
        const { createdIds } = this.editStore.commitTileOps(road.tileKey, ops, summary);
        if (createdIds[0]) {
          this.selectedRoadOsmId = createdIds[0].numericId;
          this.selectedSegmentRange = null;
        }
      } else if (seg.after) {
        ops.push({ kind: 'modify', osmId: road.osmId, label: road.label, changes: { points: seg.after }, summary: `Vía ${road.label}: tramo conservado` });
        ops.push({ kind: 'add', road: { ...patchedProps, points: seg.points, summary } });
        const { createdIds } = this.editStore.commitTileOps(road.tileKey, ops, summary);
        if (createdIds[0]) {
          this.selectedRoadOsmId = createdIds[0].numericId;
          this.selectedSegmentRange = null;
        }
      }
      this.setStatus(summary);
      return;
    }

    const summary = `Vía ${road.label}: ${parts.join(', ')}`;
    this.editStore.modifyRoad(road.tileKey, road.osmId, road.label, patch, summary);
    this.setStatus(summary);
  }

  setSelectedNodeHeight(nodeIdx: number, newY: number): void {
    const road = this.getSelectedRoad();
    if (!road || nodeIdx < 0 || nodeIdx >= road.points.length) return;
    const prevP = road.points[nodeIdx];
    const oldY = prevP.y ?? this.sampleTerrainY(prevP.x, prevP.z);
    const roundedY = Math.round(newY * 10) / 10;
    const nextPoints = road.points.map((p, idx) => ({
      x: p.x,
      z: p.z,
      y: idx === nodeIdx ? roundedY : (p.y ?? Math.round(this.sampleTerrainY(p.x, p.z) * 10) / 10),
    }));
    const summary = `Vía ${road.label}: nodo ${nodeIdx} ${roundedY >= oldY ? 'subido' : 'bajado'} de ${oldY.toFixed(1)} a ${roundedY.toFixed(1)} m`;
    this.editStore.modifyRoad(road.tileKey, road.osmId, road.label, { points: nextPoints }, summary);
    this.setStatus(summary);
  }

  smoothSelectedRoadHeights(): void {
    const road = this.getSelectedRoad();
    if (!road) return;
    const smoothed = smoothRoadHeights(road.points, (x, z) => this.sampleTerrainY(x, z), 2);
    this.editStore.modifyRoad(
      road.tileKey,
      road.osmId,
      road.label,
      { points: smoothed },
      `Vía ${road.label}: alturas suavizadas`
    );
    this.setStatus(`Alturas suavizadas en ${road.label}.`);
  }

  applyConstantSlopeToSelectedRoad(): void {
    const road = this.getSelectedRoad();
    if (!road) return;
    const sloped = applyConstantSlope(road.points, (x, z) => this.sampleTerrainY(x, z));
    this.editStore.modifyRoad(
      road.tileKey,
      road.osmId,
      road.label,
      { points: sloped },
      `Vía ${road.label}: pendiente constante entre extremos`
    );
    this.setStatus(`Pendiente constante aplicada a ${road.label}.`);
  }

  levelSelectedNodeJunction(): void {
    const road = this.getSelectedRoad();
    if (!road || this.selectedNodeIndex === null) return;
    const node = road.points[this.selectedNodeIndex];
    if (!node) return;
    const targetY = Math.round((node.y ?? this.sampleTerrainY(node.x, node.z)) * 10) / 10;
    let count = 0;
    for (const other of this.cachedRoads) {
      let touched = false;
      const pts = other.points.map((p) => {
        if (Math.hypot(p.x - node.x, p.z - node.z) < 2.5) {
          touched = true;
          return { ...p, y: targetY };
        }
        return { ...p };
      });
      if (touched) {
        this.editStore.modifyRoad(
          other.tileKey,
          other.osmId,
          other.label,
          { points: pts },
          `Vía ${other.label}: cruce nivelado a ${targetY.toFixed(1)} m`
        );
        count++;
      }
    }
    this.setStatus(`Cruce nivelado a ${targetY.toFixed(1)} m (${count} vía(s)).`);
  }

  private deleteModularSegment(seg: ModularRoadSegment): void {
    const r = seg.road;
    const baseProps = {
      roadClass: r.roadClass,
      widthM: r.widthM,
      oneway: r.oneway,
      name: r.name,
      bridge: r.bridge,
      tunnel: r.tunnel,
      layer: r.layer,
      sidewalkLeft: r.sidewalkLeft,
      sidewalkRight: r.sidewalkRight,
    };
    if (!seg.before && !seg.after) {
      this.editStore.deleteRoad(r.tileKey, r.osmId, r.label, `Vía ${r.label} borrada por completo`);
      this.setStatus(`Calle ${r.label} borrada por completo (las vías vecinas no fueron afectadas).`);
    } else if (seg.before && !seg.after) {
      this.editStore.commitTileOps(
        r.tileKey,
        [{ kind: 'modify', osmId: r.osmId, label: r.label, changes: { points: seg.before }, summary: `Tramo final de ${r.label} borrado` }],
        `Tramo de ${r.label} borrado`
      );
      this.setStatus(`Tramo borrado (${Math.round(seg.lengthM)} m). El resto de la calle sigue intacto.`);
    } else if (!seg.before && seg.after) {
      this.editStore.commitTileOps(
        r.tileKey,
        [{ kind: 'modify', osmId: r.osmId, label: r.label, changes: { points: seg.after }, summary: `Tramo inicial de ${r.label} borrado` }],
        `Tramo de ${r.label} borrado`
      );
      this.setStatus(`Tramo borrado (${Math.round(seg.lengthM)} m). El resto de la calle sigue intacto.`);
    } else if (seg.before && seg.after) {
      this.editStore.commitTileOps(
        r.tileKey,
        [
          { kind: 'modify', osmId: r.osmId, label: r.label, changes: { points: seg.before }, summary: `Vía ${r.label}: tramo A conservado` },
          { kind: 'add', road: { ...baseProps, points: seg.after, summary: `Vía ${r.label}: tramo B conservado` } },
        ],
        `Tramo central de ${r.label} borrado`
      );
      this.setStatus(`Tramo central borrado (${Math.round(seg.lengthM)} m). Los dos extremos siguen intactos.`);
    }
    if (this.selectedRoadOsmId === r.osmId) {
      this.selectedRoadOsmId = null;
      this.selectedSegmentRange = null;
      this.selectedNodeIndex = null;
    }
  }

  deleteSelectedRoad(): void {
    const road = this.getSelectedRoad();
    if (!road) return;
    const seg = this.getActiveSelectedSegment(road);
    if (seg) {
      this.deleteModularSegment(seg);
    } else {
      this.editStore.deleteRoad(road.tileKey, road.osmId, road.label, `Vía ${road.label} borrada`);
      this.selectedRoadOsmId = null;
      this.selectedSegmentRange = null;
      this.selectedNodeIndex = null;
      this.setStatus(`Calle ${road.label} borrada.`);
    }
  }

  deleteSelectedNode(): void {
    const road = this.getSelectedRoad();
    if (!road || this.selectedNodeIndex === null) return;
    if (road.points.length <= 2) {
      this.setError('Una calle necesita al menos 2 puntos. Usa Borrar para quitarla.');
      return;
    }
    const nextPts = road.points.filter((_p, idx) => idx !== this.selectedNodeIndex);
    this.editStore.modifyRoad(
      road.tileKey,
      road.osmId,
      road.label,
      { points: nextPts },
      `Vía ${road.label}: punto ${this.selectedNodeIndex + 1} borrado`
    );
    this.selectedNodeIndex = null;
    this.setStatus(`Punto quitado de ${road.label}.`);
  }

  // ---------------------------------------------------------------------------
  // Pointer & Keyboard Handlers
  // ---------------------------------------------------------------------------

  private raycastPoint(clientX: number, clientY: number): { x: number; y: number; z: number } | null {
    const cam = this.adapter.getActiveCamera();
    if (!cam) return null;
    this.ndc.set((clientX / window.innerWidth) * 2 - 1, -(clientY / window.innerHeight) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, cam);
    const hit = this.adapter.world.pickWorldPointAtRay(this.raycaster);
    if (hit) return hit;
    // Fallback horizontal plane at current targetY (reuse scratch objects)
    this.fallbackPlane.constant = -this.targetY;
    if (this.raycaster.ray.intersectPlane(this.fallbackPlane, this.fallbackHitPt)) {
      return {
        x: this.fallbackHitPt.x,
        y: this.sampleTerrainY(this.fallbackHitPt.x, this.fallbackHitPt.z),
        z: this.fallbackHitPt.z,
      };
    }
    return null;
  }

  private findClosestRoad(wx: number, wz: number, maxDistM = 7.5): LabWorldRoad | null {
    const pickPass = (allowAbsorbed: boolean): LabWorldRoad | null => {
      let best: LabWorldRoad | null = null;
      let bestD = maxDistM;
      for (let i = 0; i < this.cachedRoads.length; i++) {
        const r = this.cachedRoads[i];
        if (!allowAbsorbed && r.isVisuallyAbsorbed) continue;
        const tol = Math.max(maxDistM, r.widthM * 0.65);
        const polylines = r.solvedPolylines && r.solvedPolylines.length > 0 ? r.solvedPolylines : [r.points];
        for (let p = 0; p < polylines.length; p++) {
          const line = polylines[p];
          for (let j = 0; j < line.length - 1; j++) {
            const hit = closestPointOnSegmentXZ(wx, wz, line[j].x, line[j].z, line[j + 1].x, line[j + 1].z);
            if (hit.dist < Math.min(bestD, tol)) {
              bestD = hit.dist;
              best = r;
            }
          }
        }
      }
      return best;
    };
    return pickPass(false) ?? pickPass(true);
  }

  private findClosestHandleOnSelected(wx: number, wz: number): { kind: 'node' | 'mid'; index: number } | null {
    const road = this.getSelectedRoad();
    if (!road) return null;
    const nodeR = Math.max(4.5, this.distance * 0.032);
    for (let i = 0; i < road.points.length; i++) {
      if (Math.hypot(road.points[i].x - wx, road.points[i].z - wz) < nodeR) {
        return { kind: 'node', index: i };
      }
    }
    for (let i = 0; i < road.points.length - 1; i++) {
      const mx = (road.points[i].x + road.points[i + 1].x) * 0.5;
      const mz = (road.points[i].z + road.points[i + 1].z) * 0.5;
      if (Math.hypot(mx - wx, mz - wz) < nodeR * 0.9) {
        return { kind: 'mid', index: i };
      }
    }
    return null;
  }

  private cancelCurrentEdit(): void {
    const hadInProgressDrag =
      this.workingRoadPoints !== null ||
      this.freehandDragging ||
      this.pointerMode === 'dragNode' ||
      this.pointerMode === 'dragMid' ||
      this.pointerMode === 'dragHeight';
    const hadBuildDraft =
      this.buildPoints.length > 0 ||
      this.freehandRaw.length > 0 ||
      this.connectStartPoint !== null;

    if (hadInProgressDrag || hadBuildDraft) {
      this.workingRoadPoints = null;
      this.freehandDragging = false;
      this.freehandRaw = [];
      this.buildPoints = [];
      this.connectStartPoint = null;
      this.pointerMode = 'none';
      this.dragNodeIdx = -1;
      this.dragMidSegIdx = -1;
      this.lastMetrics = null;
      this.clearGroup(this.ghostGroup);
      this.clearGroup(this.guideGroup);
      this.rebuildHighlightsAndHandles();
      this.emitSnapshot(true);
    } else {
      this.setTool('select');
    }
  }

  handlePointerDown(e: PointerEvent): void {
    if (!this.active) return;
    this.dragLastX = e.clientX;
    this.dragLastY = e.clientY;
    this.dragMoved = false;

    if (e.button === 2) {
      this.cancelCurrentEdit();
      return;
    }
    if (e.button === 1) {
      e.preventDefault();
      this.pointerMode = 'orbit';
      return;
    }
    if (e.button !== 0) return;

    const worldHit = this.raycastPoint(e.clientX, e.clientY);
    if (!worldHit) {
      this.pointerMode = 'pan';
      return;
    }

    if (this.tool === 'terrain') {
      this.terrainDragging = true;
      this.terrainFlattenY = worldHit.y;
      this.pendingTerrainCells.clear();
      this.applyTerrainBrushAt(worldHit.x, worldHit.z);
      return;
    }

    if (this.tool === 'build' && this.drawMode === 'free') {
      const anchor = null;
      const snap = computeSnapPoint(worldHit.x, worldHit.z, this.cachedRoads, anchor, {
        snapToRoads: this.snapToRoads,
        snapAngles15: false,
        snapGuides: false,
      });
      const py = snap.y ?? this.sampleTerrainY(snap.x, snap.z) + this.elevationOffsetM;
      this.freehandDragging = true;
      this.freehandRaw = [{ x: snap.x, z: snap.z, y: py }];
      return;
    }

    if (this.tool === 'move') {
      const handle = this.findClosestHandleOnSelected(worldHit.x, worldHit.z);
      const road = this.getSelectedRoad();
      if (handle && road) {
        this.workingRoadPoints = road.points.map((p) => ({
          x: p.x,
          z: p.z,
          y: p.y ?? this.sampleTerrainY(p.x, p.z),
        }));
        if (handle.kind === 'node') {
          this.selectedNodeIndex = handle.index;
          this.linkedDragNodes = findLinkedJunctionNodes(road, handle.index, this.cachedRoads, 2.0).map((item) => ({
            item,
            points: item.road.points.map((p) => ({
              x: p.x,
              z: p.z,
              y: p.y ?? this.sampleTerrainY(p.x, p.z),
            })),
          }));
          if (e.shiftKey) {
            this.pointerMode = 'dragHeight';
            this.dragNodeIdx = handle.index;
            this.dragStartY = e.clientY;
            this.dragInitialNodeY = this.workingRoadPoints[handle.index].y ?? 0;
          } else {
            this.pointerMode = 'dragNode';
            this.dragNodeIdx = handle.index;
          }
          this.emitSnapshot(true);
          return;
        }
        if (handle.kind === 'mid') {
          this.linkedDragNodes = [];
          // Insert a curve control vertex at segment midpoint immediately
          const a = this.workingRoadPoints[handle.index];
          const b = this.workingRoadPoints[handle.index + 1];
          const midPt: LabWorldPoint = {
            x: (a.x + b.x) * 0.5,
            z: (a.z + b.z) * 0.5,
            y: ((a.y ?? 0) + (b.y ?? 0)) * 0.5,
          };
          this.workingRoadPoints.splice(handle.index + 1, 0, midPt);
          this.pointerMode = 'dragMid';
          this.dragMidSegIdx = handle.index + 1;
          this.selectedNodeIndex = this.dragMidSegIdx;
          return;
        }
      }
    }

    if (this.tool === 'select' || this.tool === 'move' || this.tool === 'upgrade') {
      this.pointerMode = 'pan';
    }
  }

  handlePointerMove(e: PointerEvent): void {
    if (!this.active) return;
    const dx = e.clientX - this.dragLastX;
    const dy = e.clientY - this.dragLastY;
    this.dragLastX = e.clientX;
    this.dragLastY = e.clientY;
    if (Math.hypot(dx, dy) > 1.5) this.dragMoved = true;

    if (this.pointerMode === 'orbit') {
      if (this.hoveredArea) this.clearAreaHover();
      this.yaw -= dx * 0.0065;
      this.pitch = clampLabPitch(this.pitch + dy * 0.0065);
      this.topDown = this.pitch > 1.42;
      return;
    }

    if (this.pointerMode === 'pan') {
      if (this.hoveredArea) this.clearAreaHover();
      const scale = this.distance * 0.0014;
      const rightX = Math.cos(this.yaw);
      const rightZ = -Math.sin(this.yaw);
      const fwdX = -Math.sin(this.yaw);
      const fwdZ = -Math.cos(this.yaw);
      this.targetX += (-dx * rightX + dy * fwdX) * scale;
      this.targetZ += (-dx * rightZ + dy * fwdZ) * scale;
      this.syncActiveTileFromTarget();
      return;
    }

    // Coalesce raycast/snap/hover work to at most once per animation frame (zero visual lag, far less CPU load)
    this.pendingPointerMove = { clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey };
  }

  private processPointerMoveWork(clientX: number, clientY: number, shiftKey: boolean): void {
    const worldHit = this.raycastPoint(clientX, clientY);
    if (!worldHit) {
      if (this.hoveredArea) this.clearAreaHover();
      return;
    }

    if (this.showAreaLabels && !this.terrainDragging && !this.freehandDragging && this.pointerMode === 'none') {
      const nextArea = findHoveredLabArea(worldHit.x, worldHit.z, this.cachedAreaIndex);
      const areaChanged = (nextArea?.id ?? null) !== (this.hoveredArea?.id ?? null);
      this.hoveredArea = nextArea;
      this.emitAreaCursor(nextArea ? { x: clientX, y: clientY } : null);
      if (areaChanged) {
        this.rebuildAreaHighlight();
        this.emitSnapshot(false);
      }
    } else if (this.hoveredArea) {
      this.clearAreaHover();
    }

    if (this.tool === 'terrain') {
      this.brushRingMesh.visible = true;
      this.brushRingMesh.position.set(worldHit.x, worldHit.y + 0.5, worldHit.z);
      this.brushRingMesh.scale.set(this.terrainBrushRadiusM, 1, this.terrainBrushRadiusM);
      if (this.terrainDragging) {
        const now = performance.now();
        if (now - this.lastTerrainStrokeMs > 40) {
          this.lastTerrainStrokeMs = now;
          this.applyTerrainBrushAt(worldHit.x, worldHit.z);
        }
      }
      return;
    }

    if (this.pointerMode === 'dragHeight' && this.workingRoadPoints && this.dragNodeIdx >= 0) {
      const deltaY = (this.dragStartY - clientY) * 0.12;
      const ny = Math.round((this.dragInitialNodeY + deltaY) * 10) / 10;
      this.workingRoadPoints[this.dragNodeIdx].y = ny;
      for (const linked of this.linkedDragNodes) {
        linked.points[linked.item.nodeIndex].y = ny;
      }
      this.previewWorkingRoad();
      return;
    }

    if (
      (this.pointerMode === 'dragNode' && this.dragNodeIdx >= 0) ||
      (this.pointerMode === 'dragMid' && this.dragMidSegIdx >= 0)
    ) {
      if (this.workingRoadPoints) {
        const idx = this.pointerMode === 'dragNode' ? this.dragNodeIdx : this.dragMidSegIdx;
        const snap = computeSnapPoint(worldHit.x, worldHit.z, this.cachedRoads, null, {
          snapToRoads: this.snapToRoads,
          snapAngles15: false,
          snapGuides: false,
        }, this.selectedRoadOsmId ?? undefined);
        const ny = snap.y ?? this.workingRoadPoints[idx].y ?? this.sampleTerrainY(snap.x, snap.z);
        this.workingRoadPoints[idx] = { x: snap.x, z: snap.z, y: ny };
        if (this.pointerMode === 'dragNode') {
          for (const linked of this.linkedDragNodes) {
            linked.points[linked.item.nodeIndex] = { x: snap.x, z: snap.z, y: ny };
          }
        }
        this.previewWorkingRoad();
      }
      return;
    }

    if (this.tool === 'build' && this.drawMode === 'free' && this.freehandDragging) {
      const last = this.freehandRaw[this.freehandRaw.length - 1];
      if (!last || Math.hypot(worldHit.x - last.x, worldHit.z - last.z) >= 3.0) {
        this.freehandRaw.push({
          x: worldHit.x,
          z: worldHit.z,
          y: this.sampleTerrainY(worldHit.x, worldHit.z) + this.elevationOffsetM,
        });
        this.updateGhostPreview();
      }
      return;
    }

    const anchor = this.buildPoints.length > 0 ? this.buildPoints[this.buildPoints.length - 1] : this.connectStartPoint;
    const snap = computeSnapPoint(worldHit.x, worldHit.z, this.cachedRoads, anchor, {
      snapToRoads: this.snapToRoads,
      snapAngles15: this.snapAngles15,
      snapGuides: this.snapGuides,
    });
    this.lastSnap = snap;
    this.cursorWorld = {
      x: snap.x,
      z: snap.z,
      y: snap.y ?? this.sampleTerrainY(snap.x, snap.z) + this.elevationOffsetM,
    };

    if (this.tool === 'build' || this.tool === 'connect') {
      if (snap.kind === 'node' || snap.kind === 'road') {
        this.snapRingMesh.visible = true;
        this.snapRingMesh.position.set(snap.x, (this.cursorWorld.y ?? worldHit.y) + 0.6, snap.z);
      } else {
        this.snapRingMesh.visible = false;
      }
      const hasActiveDraft =
        (this.tool === 'build' && (this.buildPoints.length > 0 || this.freehandDragging)) ||
        (this.tool === 'connect' && this.connectStartPoint !== null);
      if (hasActiveDraft) {
        this.updateGhostPreview();
        this.emitSnapshot(false);
      } else if ((snap.label ?? null) !== this.lastEmittedSnapLabel) {
        this.emitSnapshot(false);
      }
    } else {
      const nextHover = this.findClosestRoad(worldHit.x, worldHit.z);
      const nextSeg =
        nextHover && (this.tool === 'demolish' || this.tool === 'upgrade' || this.tool === 'select')
          ? findModularSegmentAtPoint(nextHover, worldHit.x, worldHit.z, this.cachedRoads, {
              wholeRoad: (this.tool === 'demolish' && this.demolishScope === 'whole') || shiftKey,
            })
          : null;
      const nextHandle =
        this.tool === 'move' ? this.findClosestHandleOnSelected(worldHit.x, worldHit.z) : null;
      const nextCut =
        this.tool === 'split' && nextHover
          ? projectCutPointOnRoad(nextHover, worldHit.x, worldHit.z, (x, z) => this.sampleTerrainY(x, z))?.point ?? null
          : null;

      if (nextCut) {
        this.snapRingMesh.visible = true;
        this.snapRingMesh.position.set(nextCut.x, (nextCut.y ?? worldHit.y) + 0.85, nextCut.z);
      } else if (snap.kind === 'node' || snap.kind === 'road') {
        this.snapRingMesh.visible = true;
        this.snapRingMesh.position.set(snap.x, (this.cursorWorld.y ?? worldHit.y) + 0.6, snap.z);
      } else {
        this.snapRingMesh.visible = false;
      }

      const hoverChanged =
        (nextHover?.osmId ?? null) !== (this.hoveredRoad?.osmId ?? null) ||
        (nextSeg?.startIdx ?? -1) !== (this.hoveredSegment?.startIdx ?? -1) ||
        (nextSeg?.endIdx ?? -1) !== (this.hoveredSegment?.endIdx ?? -1) ||
        (nextHandle?.kind ?? '') !== (this.hoveredHandle?.kind ?? '') ||
        (nextHandle?.index ?? -1) !== (this.hoveredHandle?.index ?? -1);

      this.hoveredRoad = nextHover;
      this.hoveredSegment = nextSeg;
      this.hoveredHandle = nextHandle;
      this.splitCutPreviewPoint = nextCut;

      if (hoverChanged) {
        this.rebuildHighlightsAndHandles();
        this.emitSnapshot(false);
      }
    }
  }

  handlePointerUp(e: PointerEvent): void {
    if (!this.active) return;

    if (e.button === 2) return;
    if (e.button === 1 && (this.pointerMode === 'pan' || this.pointerMode === 'orbit')) {
      this.pointerMode = 'none';
      return;
    }

    if (this.terrainDragging) {
      this.terrainDragging = false;
      this.commitPendingTerrainCells();
      return;
    }

    if (this.freehandDragging) {
      this.freehandDragging = false;
      if (this.freehandRaw.length >= 2) {
        const simplified = simplifyAndSmoothFreehand(this.freehandRaw, 4.5);
        this.commitNewRoadFromPoints(simplified);
      }
      this.freehandRaw = [];
      this.clearGroup(this.ghostGroup);
      return;
    }

    if (
      (this.pointerMode === 'dragNode' || this.pointerMode === 'dragMid' || this.pointerMode === 'dragHeight') &&
      this.workingRoadPoints
    ) {
      const road = this.getSelectedRoad();
      if (road) {
        const overlap = this.validateWorkingRoadOverlap(road, this.workingRoadPoints);
        if (overlap.hasOverlap) {
          this.setError(overlap.reason ?? 'No se puede mover una calle dentro de otra vía existente.');
          this.workingRoadPoints = null;
          this.linkedDragNodes = [];
          this.pointerMode = 'none';
          this.dragNodeIdx = -1;
          this.dragMidSegIdx = -1;
          this.lastMetrics = null;
          this.clearGroup(this.ghostGroup);
          this.emitSnapshot(true);
          return;
        }
        const labelAction =
          this.pointerMode === 'dragHeight'
            ? `altura de punto ${this.dragNodeIdx + 1}`
            : this.pointerMode === 'dragMid'
              ? 'curvatura'
              : `punto ${this.dragNodeIdx + 1} movido`;
        const opsByTile = new Map<
          string,
          Array<{ kind: 'modify'; osmId: number; label: string; changes: { points: LabWorldPoint[] }; summary: string }>
        >();
        const pushOp = (tileKey: string, osmId: number, label: string, points: LabWorldPoint[], summary: string) => {
          let arr = opsByTile.get(tileKey);
          if (!arr) {
            arr = [];
            opsByTile.set(tileKey, arr);
          }
          arr.push({ kind: 'modify', osmId, label, changes: { points }, summary });
        };
        pushOp(road.tileKey, road.osmId, road.label, this.workingRoadPoints, `Vía ${road.label}: ${labelAction}`);
        for (const linked of this.linkedDragNodes) {
          pushOp(
            linked.item.road.tileKey,
            linked.item.road.osmId,
            linked.item.road.label,
            linked.points,
            `Esquina unida en ${linked.item.road.label}`
          );
        }
        opsByTile.forEach((ops, tk) => {
          this.editStore.commitTileOps(tk, ops, `Calle ${road.label}: ${labelAction}`);
        });
        const extra = this.linkedDragNodes.length > 0 ? ` (+${this.linkedDragNodes.length} conectada/s)` : '';
        this.setStatus(`Actualizada ${road.label}${extra}.`);
      }
      this.workingRoadPoints = null;
      this.linkedDragNodes = [];
      this.pointerMode = 'none';
      this.dragNodeIdx = -1;
      this.dragMidSegIdx = -1;
      this.lastMetrics = null;
      this.clearGroup(this.ghostGroup);
      return;
    }

    const wasPanOrOrbit = this.pointerMode === 'pan' || this.pointerMode === 'orbit';
    this.pointerMode = 'none';
    if (e.button !== 0 || (wasPanOrOrbit && this.dragMoved)) return;

    const worldHit = this.raycastPoint(e.clientX, e.clientY);
    if (!worldHit) return;

    if (this.tool === 'select' || this.tool === 'move' || this.tool === 'upgrade') {
      const picked = this.findClosestRoad(worldHit.x, worldHit.z);
      this.selectedRoadOsmId = picked?.osmId ?? null;
      this.selectedNodeIndex = null;
      if (picked) {
        const seg = findModularSegmentAtPoint(picked, worldHit.x, worldHit.z, this.cachedRoads, {
          wholeRoad: e.shiftKey,
        });
        this.selectedSegmentRange = {
          startIdx: seg.startIdx,
          endIdx: seg.endIdx,
          isPartial: seg.isPartial,
          lengthM: seg.lengthM,
        };
        this.editSegmentOnly = seg.isPartial && !e.shiftKey;
      } else {
        this.selectedSegmentRange = null;
        this.editSegmentOnly = true;
      }
      this.rebuildHighlightsAndHandles();
      this.emitSnapshot(true);
      return;
    }

    if (this.tool === 'demolish') {
      const picked = this.findClosestRoad(worldHit.x, worldHit.z);
      if (picked) {
        const whole = this.demolishScope === 'whole' || e.shiftKey;
        const seg = findModularSegmentAtPoint(picked, worldHit.x, worldHit.z, this.cachedRoads, {
          wholeRoad: whole,
        });
        this.deleteModularSegment(seg);
        this.hoveredRoad = null;
        this.hoveredSegment = null;
        this.rebuildHighlightsAndHandles();
      } else {
        this.setError('Apunta a una calle para borrarla.');
      }
      return;
    }

    if (this.tool === 'split') {
      const picked = this.findClosestRoad(worldHit.x, worldHit.z);
      if (!picked) {
        this.setError('Haz clic sobre una calle para partirla.');
        return;
      }
      const split = splitPolylineAtPoint(picked.points, worldHit.x, worldHit.z, (x, z) => this.sampleTerrainY(x, z));
      if (!split) {
        this.setError('No se pudo partir la calle en ese punto.');
        return;
      }
      this.editStore.commitTileOps(
        picked.tileKey,
        [
          { kind: 'modify', osmId: picked.osmId, label: picked.label, changes: { points: split.first }, summary: `Vía ${picked.label}: partida (tramo A)` },
          {
            kind: 'add',
            road: {
              roadClass: picked.roadClass,
              widthM: picked.widthM,
              oneway: picked.oneway,
              name: picked.name,
              bridge: picked.bridge,
              tunnel: picked.tunnel,
              layer: picked.layer,
              sidewalkLeft: picked.sidewalkLeft,
              sidewalkRight: picked.sidewalkRight,
              points: split.second,
              summary: `Vía ${picked.label}: partida (tramo B)`,
            },
          },
        ],
        `Calle ${picked.label} partida en 2 tramos`
      );
      this.setStatus(`Calle ${picked.label} partida en 2 tramos independientes.`);
      return;
    }

    if (this.tool === 'connect') {
      const snap = computeSnapPoint(worldHit.x, worldHit.z, this.cachedRoads, this.connectStartPoint, {
        snapToRoads: true,
        snapAngles15: this.snapAngles15,
        snapGuides: this.snapGuides,
        snapRadiusM: 14,
      });
      const pt: LabWorldPoint = {
        x: snap.x,
        z: snap.z,
        y: snap.y ?? this.sampleTerrainY(snap.x, snap.z) + this.elevationOffsetM,
      };
      if (!this.connectStartPoint) {
        this.connectStartPoint = pt;
        this.setStatus('Ahora haz clic en el segundo extremo o calle para unir.');
      } else {
        this.commitNewRoadFromPoints([this.connectStartPoint, pt]);
        this.connectStartPoint = null;
        this.clearGroup(this.ghostGroup);
      }
      this.emitSnapshot(true);
      return;
    }

    if (this.tool === 'build') {
      const anchor = this.buildPoints.length > 0 ? this.buildPoints[this.buildPoints.length - 1] : null;
      const snap = computeSnapPoint(worldHit.x, worldHit.z, this.cachedRoads, anchor, {
        snapToRoads: this.snapToRoads,
        snapAngles15: this.snapAngles15,
        snapGuides: this.snapGuides,
      });
      const pt: LabWorldPoint = {
        x: snap.x,
        z: snap.z,
        y: snap.y ?? this.sampleTerrainY(snap.x, snap.z) + this.elevationOffsetM,
      };
      if (this.drawMode === 'straight') {
        if (this.buildPoints.length === 0) {
          this.buildPoints = [pt];
        } else {
          const ok = this.commitNewRoadFromPoints([this.buildPoints[0], pt]);
          if (ok) {
            // Cities: Skylines continuous chaining! Click right or Esc to stop chaining.
            this.buildPoints = [pt];
          }
          this.clearGroup(this.ghostGroup);
          this.clearGroup(this.guideGroup);
          this.lastMetrics = null;
        }
      } else if (this.drawMode === 'curve') {
        if (this.buildPoints.length < 2) {
          this.buildPoints.push(pt);
        } else {
          const curve = sampleQuadraticBezier(this.buildPoints[0], this.buildPoints[1], pt, 16);
          const ok = this.commitNewRoadFromPoints(curve);
          if (ok) {
            this.buildPoints = [pt];
          }
          this.clearGroup(this.ghostGroup);
          this.clearGroup(this.guideGroup);
          this.lastMetrics = null;
        }
      }
      this.emitSnapshot(true);
    }
  }

  handleWheel(e: WheelEvent): void {
    if (!this.active) return;
    const delta = resolveLabWheelDelta(e.deltaY, e.deltaX);
    if (e.shiftKey) {
      this.cameraYOffsetM = stepLabCameraYOffsetByWheel(this.cameraYOffsetM, this.distance, delta);
      this.emitSnapshot(false);
      return;
    }
    this.distance = stepLabDistanceByWheel(this.distance, delta);
  }

  handleKeyDown(e: KeyboardEvent): void {
    if (!this.active) return;
    if (
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLTextAreaElement ||
      e.target instanceof HTMLSelectElement
    ) {
      return;
    }

    const code = e.code;
    this.keysHeld.add(code);

    if ((e.ctrlKey || e.metaKey) && code === 'KeyZ') {
      e.preventDefault();
      if (e.shiftKey) this.redo();
      else this.undo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && code === 'KeyY') {
      e.preventDefault();
      this.redo();
      return;
    }
    if (code === 'Escape') {
      this.cancelCurrentEdit();
      return;
    }
    if ((code === 'Delete' || code === 'Backspace') && this.selectedNodeIndex !== null && this.selectedRoadOsmId !== null) {
      e.preventDefault();
      this.deleteSelectedNode();
      return;
    }
    if (code === 'PageUp') {
      e.preventDefault();
      this.adjustElevationOffset(1);
      return;
    }
    if (code === 'PageDown') {
      e.preventDefault();
      this.adjustElevationOffset(-1);
      return;
    }
    if (code === 'KeyT') {
      this.toggleTopDown();
      return;
    }
    if (code === 'KeyM') {
      this.setTool('move');
      return;
    }
    if (code === 'KeyU') {
      this.setTool('upgrade');
      return;
    }
    if (code === 'KeyB') {
      this.setTool('demolish');
      return;
    }
    if (code === 'KeyC') {
      this.setTool('connect');
      return;
    }
    if (code === 'KeyX') {
      this.setTool('split');
      return;
    }
    if (code === 'KeyG') {
      this.setTool('terrain');
      return;
    }
    if (code.startsWith('Digit')) {
      const n = Number(code.slice(5));
      if (n >= 1 && n <= 6) {
        this.setRoadClass((n - 1) as RoadClassId);
      }
    }
  }

  handleKeyUp(e: KeyboardEvent): void {
    this.keysHeld.delete(e.code);
  }

  // ---------------------------------------------------------------------------
  // Terrain Brush (Stage 5)
  // ---------------------------------------------------------------------------

  private applyTerrainBrushAt(wx: number, wz: number): void {
    const manifest = this.adapter.streamer.getManifest();
    if (!manifest) return;
    const tileKey = this.activeTileKey;
    const rawTile = this.adapter.streamer.getTile(tileKey);
    const rawGrid = this.adapter.streamer.getHeightGrid(tileKey);
    if (!rawTile || !rawGrid) return;

    const n = rawGrid.samplesPerSide;
    const half = manifest.tileSize * 0.5;
    const r = this.terrainBrushRadiusM;
    const step = manifest.tileSize / (n - 1);

    for (let row = 0; row < n; row++) {
      const gz = rawTile.centerZ - half + row * step;
      if (Math.abs(gz - wz) > r) continue;
      for (let col = 0; col < n; col++) {
        const gx = rawTile.centerX - half + col * step;
        const dist = Math.hypot(gx - wx, gz - wz);
        if (dist > r) continue;
        const falloff = 0.5 * (1 + Math.cos((dist / r) * Math.PI));
        const key = `${row}_${col}`;
        const existing = this.pendingTerrainCells.get(key);
        const curY = existing
          ? existing.heightDm * 0.1
          : (this.adapter.world.sampleRawTerrainHeightAt(gx, gz) ?? rawGrid.heightsY[row * n + col]);
        let nextY = curY;
        if (this.terrainBrushMode === 'raise') {
          nextY = curY + this.terrainBrushStrength * 0.35 * falloff;
        } else if (this.terrainBrushMode === 'lower') {
          nextY = curY - this.terrainBrushStrength * 0.35 * falloff;
        } else if (this.terrainBrushMode === 'flatten' && this.terrainFlattenY !== null) {
          nextY = curY + (this.terrainFlattenY - curY) * 0.35 * falloff;
        } else if (this.terrainBrushMode === 'smooth') {
          const avg =
            ((this.adapter.world.sampleRawTerrainHeightAt(gx - step, gz) ?? curY) +
              (this.adapter.world.sampleRawTerrainHeightAt(gx + step, gz) ?? curY) +
              (this.adapter.world.sampleRawTerrainHeightAt(gx, gz - step) ?? curY) +
              (this.adapter.world.sampleRawTerrainHeightAt(gx, gz + step) ?? curY)) *
            0.25;
          nextY = curY + (avg - curY) * 0.45 * falloff;
        }
        this.pendingTerrainCells.set(key, {
          row,
          col,
          heightDm: Math.round(nextY * 10),
        });
      }
    }
  }

  private commitPendingTerrainCells(): void {
    const cells = Array.from(this.pendingTerrainCells.values());
    this.pendingTerrainCells.clear();
    if (cells.length === 0) return;
    const labelMap: Record<LabTerrainBrushMode, string> = {
      raise: 'elevado',
      lower: 'rebajado',
      flatten: 'aplanado',
      smooth: 'suavizado',
    };
    this.editStore.addTerrainEdit(this.activeTileKey, {
      id: `ter_${Date.now().toString(36)}`,
      kind: this.terrainBrushMode,
      cells,
      summary: `Terreno ${labelMap[this.terrainBrushMode]} (${cells.length} celdas en ${this.activeTileKey})`,
    });
    this.setStatus(`Terreno ${labelMap[this.terrainBrushMode]} en tile ${this.activeTileKey}.`);
  }

  // ---------------------------------------------------------------------------
  // Road Creation & Geometry Rendering Helpers
  // ---------------------------------------------------------------------------

  private buildWorldPillarObstacles(): {
    roads: SmartPillarRoadObstacle[];
    rail: TileRail[];
    water: TileWater[];
  } {
    const roads: SmartPillarRoadObstacle[] = this.cachedRoads.map((r) => ({
      osmId: r.osmId,
      isBridge: r.bridge,
      tunnel: r.tunnel,
      roadClass: r.roadClass,
      halfW: Math.max(1.5, r.widthM * 0.5),
      sidewalkLeft: r.sidewalkLeft,
      sidewalkRight: r.sidewalkRight,
      points: r.points.map((p) => ({
        x: p.x,
        z: p.z,
        y: p.y ?? this.sampleTerrainY(p.x, p.z),
      })),
    }));

    const rail: TileRail[] = [];
    const water: TileWater[] = [];
    const keys = getTileAndNeighborKeys(this.activeTileKey);
    for (const key of keys) {
      const tile = this.adapter.streamer.getTile(key);
      if (!tile) continue;
      const cxDm = Math.round(tile.centerX * 10);
      const czDm = Math.round(tile.centerZ * 10);
      for (const rr of tile.rail) {
        const ptsDm = rr.ptsDm.slice();
        for (let i = 0; i < ptsDm.length - 1; i += 2) {
          ptsDm[i] += cxDm;
          ptsDm[i + 1] += czDm;
        }
        rail.push({ ...rr, ptsDm });
      }
      for (const ww of tile.water) {
        const ptsDm = ww.ptsDm.slice();
        for (let i = 0; i < ptsDm.length - 1; i += 2) {
          ptsDm[i] += cxDm;
          ptsDm[i + 1] += czDm;
        }
        water.push({ ...ww, ptsDm });
      }
    }
    return { roads, rail, water };
  }

  private resolveDraftPointsAndPillars(points: ReadonlyArray<LabWorldPoint>, effectiveWidthM: number) {
    const deckPts =
      this.buildElevationMode === 'ground'
        ? points.map((p) => {
            const ty = this.sampleTerrainY(p.x, p.z);
            return { ...p, y: Math.max(ty, p.y ?? ty + this.elevationOffsetM) };
          })
        : interpolateFloatingDeckPoints(points, (x, z) => this.sampleTerrainY(x, z), this.elevationOffsetM, {
            forceBridge: this.buildElevationMode === 'bridge',
            minDipM: 5.5,
          });
    const metrics = validateRoadDraft(
      deckPts,
      effectiveWidthM,
      this.elevationOffsetM,
      (x, z) => this.sampleTerrainY(x, z),
      this.cachedRoads,
      this.cachedBuildings,
      { elevationMode: this.buildElevationMode }
    );
    let pillarRes: ReturnType<typeof computeSmartBridgePillars> | null = null;
    if (metrics.autoBridge && deckPts.length >= 2) {
      const obs = this.buildWorldPillarObstacles();
      pillarRes = computeSmartBridgePillars(
        deckPts.map((p) => ({ x: p.x, z: p.z, y: p.y ?? this.sampleTerrainY(p.x, p.z) + this.elevationOffsetM })),
        Math.max(1.5, effectiveWidthM * 0.5),
        -999999999,
        (x, z) => this.sampleTerrainY(x, z),
        obs,
        { allowShortFloatingSpan: true, minHeightM: 2.5 }
      );
      metrics.pillarCount = pillarRes.pillars.length;
      metrics.pillarShiftedCount = pillarRes.shiftedCount;
      metrics.pillarSkippedCount = pillarRes.skippedCount;
    }
    return { deckPts, metrics, pillarRes };
  }

  private commitNewRoadFromPoints(points: LabWorldPoint[]): boolean {
    const manifest = this.adapter.streamer.getManifest();
    if (!manifest) return false;
    const preset = getRoadPreset(this.roadClass);
    const effectiveWidthM = this.getBuildEffectiveWidthM();
    const { deckPts, metrics } = this.resolveDraftPointsAndPillars(points, effectiveWidthM);
    if (!metrics.valid) {
      this.setError(metrics.reasons[0] ?? 'Trazo inválido.');
      return false;
    }
    const ownerTileKey = worldToTileCoords(deckPts[0].x, deckPts[0].z, manifest).key;
    const roundedPts: LabWorldPoint[] = deckPts.map((p) => {
      const ty = this.sampleTerrainY(p.x, p.z);
      const safeY = Math.max(ty, p.y ?? ty + this.elevationOffsetM);
      return {
        x: Math.round(p.x * 10) / 10,
        z: Math.round(p.z * 10) / 10,
        y: Math.round(safeY * 10) / 10,
      };
    });
    const pillarNote =
      metrics.autoBridge && (metrics.pillarCount ?? 0) > 0
        ? ` · ${metrics.pillarCount} col.`
        : '';
    const flags = metrics.autoBridge ? ` [puente${pillarNote}]` : '';
    const onewayNote = this.buildOneway !== 0 ? ' · 1 sentido' : '';
    const summary = `Nueva ${preset.label.toLowerCase()} (${effectiveWidthM.toFixed(1)} m, ${metrics.lengthM.toFixed(0)} m)${onewayNote}${flags}`;

    // Auto-split crossed/T-junction surface roads so future edits & demolishes are immediately modular!
    // Never split roads underneath an elevated bridge.
    const splitTargets = !metrics.autoBridge
      ? findRoadCrossingSplitPoints(roundedPts, this.cachedRoads, (x, z) => this.sampleTerrainY(x, z), this.elevationOffsetM)
      : [];
    const ownerOps: Array<
      | { kind: 'add'; road: Parameters<TileEditStore['addNewRoad']>[1] }
      | { kind: 'modify'; osmId: number; label: string; changes: { points: LabWorldPoint[] }; summary: string }
    > = [
      {
        kind: 'add',
        road: {
          roadClass: this.roadClass,
          widthM: effectiveWidthM,
          oneway: this.buildOneway,
          name: '',
          bridge: metrics.autoBridge,
          tunnel: false,
          layer: metrics.autoBridge ? 1 : 0,
          sidewalkLeft: this.buildSidewalkLeft,
          sidewalkRight: this.buildSidewalkRight,
          points: roundedPts,
          elevationOffsetM: this.elevationOffsetM || undefined,
          summary,
        },
      },
    ];
    for (const sp of splitTargets) {
      const split = splitPolylineAtPoint(sp.road.points, sp.x, sp.z, (x, z) => this.sampleTerrainY(x, z));
      if (!split) continue;
      const targetOps = sp.road.tileKey === ownerTileKey ? ownerOps : [];
      targetOps.push(
        { kind: 'modify', osmId: sp.road.osmId, label: sp.road.label, changes: { points: split.first }, summary: `Cruce creado en ${sp.road.label} (A)` },
        {
          kind: 'add',
          road: {
            roadClass: sp.road.roadClass,
            widthM: sp.road.widthM,
            oneway: sp.road.oneway,
            name: sp.road.name,
            bridge: sp.road.bridge,
            tunnel: sp.road.tunnel,
            layer: sp.road.layer,
            sidewalkLeft: sp.road.sidewalkLeft,
            sidewalkRight: sp.road.sidewalkRight,
            points: split.second,
            summary: `Cruce creado en ${sp.road.label} (B)`,
          },
        }
      );
      if (sp.road.tileKey !== ownerTileKey) {
        this.editStore.commitTileOps(sp.road.tileKey, targetOps, `Cruce en ${sp.road.label}`);
      }
    }
    this.editStore.commitTileOps(ownerTileKey, ownerOps, summary);
    this.setStatus(splitTargets.length > 0 ? `${summary} · cruce modular` : summary);
    return true;
  }

  private resolveSolvedYAtXZ(
    road: LabWorldRoad,
    wx: number,
    wz: number,
    fallbackY?: number
  ): number {
    const solved = road.solvedPolylines;
    if (solved && solved.length > 0) {
      let bestDist = Infinity;
      let bestY: number | null = null;
      for (let p = 0; p < solved.length; p++) {
        const line = solved[p];
        for (let j = 0; j < line.length - 1; j++) {
          const a = line[j];
          const b = line[j + 1];
          if (a.y === undefined || b.y === undefined) continue;
          const hit = closestPointOnSegmentXZ(wx, wz, a.x, a.z, b.x, b.z);
          if (hit.dist < bestDist) {
            bestDist = hit.dist;
            bestY = a.y + (b.y - a.y) * hit.t;
          }
        }
      }
      if (bestY !== null) return bestY;
    }
    return fallbackY ?? this.sampleTerrainY(wx, wz);
  }

  private resolveRoadRibbonPolylines(
    road: LabWorldRoad,
    segmentPoints?: ReadonlyArray<LabWorldPoint>,
    isPartial = false
  ): ReadonlyArray<ReadonlyArray<LabWorldPoint>> {
    const solved = road.solvedPolylines;
    if (!solved || solved.length === 0) {
      return [segmentPoints ?? road.points];
    }
    if (!isPartial || !segmentPoints || segmentPoints.length < 2) {
      return solved;
    }

    const matchTolM = Math.max(1.5, road.widthM * 0.25);
    const pointDistToSegment = (wx: number, wz: number): number => {
      let best = Infinity;
      for (let j = 0; j < segmentPoints.length - 1; j++) {
        const d = closestPointOnSegmentXZ(
          wx,
          wz,
          segmentPoints[j].x,
          segmentPoints[j].z,
          segmentPoints[j + 1].x,
          segmentPoints[j + 1].z
        ).dist;
        if (d < best) best = d;
      }
      return best;
    };

    const runs: LabWorldPoint[][] = [];
    for (let p = 0; p < solved.length; p++) {
      const line = solved[p];
      let cur: LabWorldPoint[] = [];
      for (let k = 0; k < line.length; k++) {
        const pt = line[k];
        if (pointDistToSegment(pt.x, pt.z) <= matchTolM) {
          cur.push(pt);
        } else if (cur.length >= 2) {
          runs.push(cur);
          cur = [];
        } else {
          cur = [];
        }
      }
      if (cur.length >= 2) runs.push(cur);
    }

    if (runs.length > 0) return runs;
    return [
      segmentPoints.map((pt) => ({
        x: pt.x,
        z: pt.z,
        y: this.resolveSolvedYAtXZ(road, pt.x, pt.z, pt.y),
      })),
    ];
  }

  private buildMultiRibbonGeometry(
    polylines: ReadonlyArray<ReadonlyArray<LabWorldPoint>>,
    widthM: number,
    yLiftM: number
  ): THREE.BufferGeometry | null {
    if (polylines.length === 0) return null;
    if (polylines.length === 1) return this.buildRibbonGeometry(polylines[0], widthM, yLiftM);

    const half = widthM * 0.5;
    const positions: number[] = [];
    const indices: number[] = [];
    let vertexOffset = 0;
    for (let p = 0; p < polylines.length; p++) {
      const points = polylines[p];
      if (points.length < 2) continue;
      for (let i = 0; i < points.length; i++) {
        const prev = points[Math.max(0, i - 1)];
        const next = points[Math.min(points.length - 1, i + 1)];
        const tx = next.x - prev.x;
        const tz = next.z - prev.z;
        const len = Math.hypot(tx, tz) || 1;
        const nx = -tz / len;
        const nz = tx / len;
        const py = (points[i].y ?? this.sampleTerrainY(points[i].x, points[i].z)) + yLiftM;
        positions.push(points[i].x + nx * half, py, points[i].z + nz * half);
        positions.push(points[i].x - nx * half, py, points[i].z - nz * half);
        if (i < points.length - 1) {
          const b = vertexOffset + i * 2;
          indices.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
        }
      }
      vertexOffset += points.length * 2;
    }
    if (indices.length === 0) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private buildRibbonGeometry(
    points: ReadonlyArray<LabWorldPoint>,
    widthM: number,
    yLiftM: number
  ): THREE.BufferGeometry | null {
    if (points.length < 2) return null;
    const half = widthM * 0.5;
    const positions: number[] = [];
    const indices: number[] = [];
    for (let i = 0; i < points.length; i++) {
      const prev = points[Math.max(0, i - 1)];
      const next = points[Math.min(points.length - 1, i + 1)];
      const tx = next.x - prev.x;
      const tz = next.z - prev.z;
      const len = Math.hypot(tx, tz) || 1;
      const nx = -tz / len;
      const nz = tx / len;
      const py = (points[i].y ?? this.sampleTerrainY(points[i].x, points[i].z)) + yLiftM;
      positions.push(points[i].x + nx * half, py, points[i].z + nz * half);
      positions.push(points[i].x - nx * half, py, points[i].z - nz * half);
      if (i < points.length - 1) {
        const b = i * 2;
        indices.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private validateWorkingRoadOverlap(road: LabWorldRoad, workingPoints: ReadonlyArray<LabWorldPoint>) {
    const movedByOsmId = new Map<number, LabWorldPoint[]>();
    movedByOsmId.set(road.osmId, workingPoints.map((p) => ({ ...p })));
    for (const linked of this.linkedDragNodes) {
      movedByOsmId.set(linked.item.road.osmId, linked.points.map((p) => ({ ...p })));
    }
    const effectiveRoads: LabWorldRoad[] = this.cachedRoads.map((r) => {
      const movedPts = movedByOsmId.get(r.osmId);
      return movedPts ? { ...r, points: movedPts } : r;
    });

    const sampleY = (x: number, z: number) => this.sampleTerrainY(x, z);
    const primary = checkRoadOverlapRules(workingPoints, road.widthM, 0, sampleY, effectiveRoads, {
      excludeOsmIds: [road.osmId],
    });
    if (primary.hasOverlap) return primary;

    for (const linked of this.linkedDragNodes) {
      const res = checkRoadOverlapRules(linked.points, linked.item.road.widthM, 0, sampleY, effectiveRoads, {
        excludeOsmIds: [linked.item.road.osmId],
      });
      if (res.hasOverlap) return res;
    }
    return primary;
  }

  private addOverlapConflictHighlights(overlapRoadIds: ReadonlyArray<number>): void {
    if (overlapRoadIds.length === 0) return;
    const seen = new Set<number>();
    for (const osmId of overlapRoadIds) {
      if (seen.has(osmId)) continue;
      seen.add(osmId);
      const conflictRoad = this.cachedRoads.find((r) => r.osmId === osmId);
      if (!conflictRoad) continue;
      const geo = this.buildMultiRibbonGeometry(
        this.resolveRoadRibbonPolylines(conflictRoad),
        conflictRoad.widthM + 1.4,
        0.38
      );
      if (geo) this.ghostGroup.add(new THREE.Mesh(geo, this.matDemolishRoad));
    }
  }

  private previewWorkingRoad(): void {
    this.clearGroup(this.ghostGroup);
    if (!this.workingRoadPoints) return;
    const road = this.getSelectedRoad();
    const widthM = road?.widthM ?? 6.0;
    const overlap = road ? this.validateWorkingRoadOverlap(road, this.workingRoadPoints) : null;
    const mat = overlap?.hasOverlap ? this.matInvalidGhost : this.matValidGhost;
    const geo = this.buildRibbonGeometry(this.workingRoadPoints, widthM + 0.6, 0.55);
    if (geo) this.ghostGroup.add(new THREE.Mesh(geo, mat));
    for (const linked of this.linkedDragNodes) {
      const lGeo = this.buildRibbonGeometry(linked.points, linked.item.road.widthM + 0.4, 0.52);
      if (lGeo) this.ghostGroup.add(new THREE.Mesh(lGeo, mat));
    }
    if (overlap?.hasOverlap) {
      this.addOverlapConflictHighlights(overlap.overlapRoadIds);
      const lengthM = computePolylineLengthM(this.workingRoadPoints);
      const first = this.workingRoadPoints[0];
      const last = this.workingRoadPoints[this.workingRoadPoints.length - 1];
      const angleDeg =
        first && last
          ? ((Math.atan2(last.z - first.z, last.x - first.x) * 180) / Math.PI + 360) % 360
          : 0;
      this.lastMetrics = {
        valid: false,
        reasons: overlap.reason ? [overlap.reason] : ['No se puede mover dentro de otra vía.'],
        lengthM,
        maxSlopePct: 0,
        avgSlopePct: 0,
        angleDeg,
        autoBridge: road?.bridge ?? false,
        autoTunnel: false,
        crossingRoadIds: [],
        overlapRoadIds: overlap.overlapRoadIds,
        overlapKind: overlap.kind,
      };
      this.emitSnapshot(false);
    } else if (this.lastMetrics) {
      this.lastMetrics = null;
      this.emitSnapshot(false);
    }
  }

  private updateGhostPreview(): void {
    this.clearGroup(this.ghostGroup);
    this.clearGroup(this.guideGroup);

    let pts: LabWorldPoint[] = [];
    if (this.tool === 'connect' && this.connectStartPoint && this.cursorWorld) {
      pts = [this.connectStartPoint, this.cursorWorld];
    } else if (this.tool === 'build') {
      if (this.drawMode === 'free' && this.freehandRaw.length >= 2) {
        pts = simplifyAndSmoothFreehand(this.freehandRaw, 4.5);
      } else if (this.drawMode === 'straight' && this.buildPoints.length === 1 && this.cursorWorld) {
        pts = [this.buildPoints[0], this.cursorWorld];
      } else if (this.drawMode === 'curve' && this.buildPoints.length === 1 && this.cursorWorld) {
        pts = [this.buildPoints[0], this.cursorWorld];
      } else if (this.drawMode === 'curve' && this.buildPoints.length === 2 && this.cursorWorld) {
        pts = sampleQuadraticBezier(this.buildPoints[0], this.buildPoints[1], this.cursorWorld, 16);
      }
    }

    if (pts.length < 2) {
      this.lastMetrics = null;
      return;
    }

    const effectiveWidthM = this.getBuildEffectiveWidthM();
    const { deckPts, metrics, pillarRes } = this.resolveDraftPointsAndPillars(pts, effectiveWidthM);
    this.lastMetrics = metrics;

    const geo = this.buildRibbonGeometry(deckPts, effectiveWidthM, 0.45);
    if (geo) {
      this.ghostGroup.add(new THREE.Mesh(geo, metrics.valid ? this.matValidGhost : this.matInvalidGhost));
    }
    if (!metrics.valid && metrics.overlapRoadIds && metrics.overlapRoadIds.length > 0) {
      this.addOverlapConflictHighlights(metrics.overlapRoadIds);
    }

    // Live 3D preview of automatic Cities: Skylines-style bridge columns
    if (pillarRes && pillarRes.pillars.length > 0) {
      for (const pl of pillarRes.pillars) {
        const colH = Math.max(1.2, pl.deckY - pl.groundY + 0.5);
        const colGeo = new THREE.BoxGeometry(pl.halfW * 2, colH, pl.halfW * 2);
        const colMesh = new THREE.Mesh(
          colGeo,
          pl.shifted ? this.matPreviewPillarShifted : this.matPreviewPillarClear
        );
        colMesh.position.set(pl.x, pl.groundY - 0.5 + colH * 0.5, pl.z);
        this.ghostGroup.add(colMesh);
      }
    }

    if (this.lastSnap.guideSegment) {
      const [ga, gb] = this.lastSnap.guideSegment;
      const gy = (ga.y ?? this.sampleTerrainY(ga.x, ga.z)) + 0.9;
      const lGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(ga.x, gy, ga.z),
        new THREE.Vector3(gb.x, gy, gb.z),
      ]);
      this.guideGroup.add(new THREE.Line(lGeo, this.matGuideLine));
    }
  }

  private rebuildTileBorders(): void {
    this.clearGroup(this.bordersGroup);
    this.bordersGroup.visible = this.showTileBorders;
    if (!this.showTileBorders) return;
    const manifest = this.adapter.streamer.getManifest();
    if (!manifest) return;
    const half = manifest.tileSize * 0.5;
    const keys = getTileAndNeighborKeys(this.activeTileKey);
    for (const key of keys) {
      const center = tileKeyToCenterWorld(key, manifest);
      if (!center) continue;
      const isMain = key === this.activeTileKey;
      const corners = [
        [center.centerX - half, center.centerZ - half],
        [center.centerX + half, center.centerZ - half],
        [center.centerX + half, center.centerZ + half],
        [center.centerX - half, center.centerZ + half],
      ];
      const pts: THREE.Vector3[] = [];
      for (const [x, z] of corners) {
        const y = this.sampleTerrainY(x, z) + (isMain ? 1.8 : 1.1);
        pts.push(new THREE.Vector3(x, y, z));
      }
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      this.bordersGroup.add(new THREE.LineLoop(geo, isMain ? this.matTileBorderMain : this.matTileBorderNbr));
    }
  }

  private rebuildHighlightsAndHandles(): void {
    this.clearGroup(this.roadHighlightGroup);
    this.clearGroup(this.handlesGroup);

    const selected = this.getSelectedRoad();
    if (this.hoveredRoad && (this.tool === 'demolish' || this.hoveredRoad.osmId !== selected?.osmId)) {
      const hoverPolylines = this.resolveRoadRibbonPolylines(
        this.hoveredRoad,
        this.hoveredSegment?.points,
        Boolean(this.hoveredSegment?.isPartial)
      );
      const geo = this.buildMultiRibbonGeometry(hoverPolylines, this.hoveredRoad.widthM + 0.6, 0.24);
      if (geo) {
        this.roadHighlightGroup.add(
          new THREE.Mesh(geo, this.tool === 'demolish' ? this.matDemolishRoad : this.matHoverRoad)
        );
      }
    }

    if (selected) {
      const activeSeg = this.getActiveSelectedSegment(selected);
      const selPolylines = this.resolveRoadRibbonPolylines(
        selected,
        activeSeg?.points,
        Boolean(activeSeg?.isPartial)
      );
      const geo = this.buildMultiRibbonGeometry(selPolylines, selected.widthM + 0.8, 0.32);
      if (geo) {
        this.roadHighlightGroup.add(new THREE.Mesh(geo, this.matSelectedRoad));
      }

      if (this.tool === 'move' || this.tool === 'select') {
        const baseR = Math.max(1.2, this.distance * 0.011);
        for (let i = 0; i < selected.points.length; i++) {
          const p = selected.points[i];
          const py = this.resolveSolvedYAtXZ(selected, p.x, p.z, p.y) + 0.75;
          const isHovered = this.hoveredHandle?.kind === 'node' && this.hoveredHandle.index === i;
          const isSelected = i === this.selectedNodeIndex;
          const m = new THREE.Mesh(this.sharedNodeHandleGeo, isSelected || isHovered ? this.matNodeSelected : this.matNodeHandle);
          m.position.set(p.x, py, p.z);
          m.scale.setScalar(isHovered ? baseR * 1.38 : baseR);
          this.handlesGroup.add(m);
        }
        if (this.tool === 'move') {
          for (let i = 0; i < selected.points.length - 1; i++) {
            const a = selected.points[i];
            const b = selected.points[i + 1];
            const mx = (a.x + b.x) * 0.5;
            const mz = (a.z + b.z) * 0.5;
            const my =
              this.resolveSolvedYAtXZ(
                selected,
                mx,
                mz,
                a.y !== undefined && b.y !== undefined ? (a.y + b.y) * 0.5 : undefined
              ) + 0.65;
            const isHoveredMid = this.hoveredHandle?.kind === 'mid' && this.hoveredHandle.index === i;
            const m = new THREE.Mesh(this.sharedMidHandleGeo, isHoveredMid ? this.matNodeSelected : this.matMidHandle);
            m.position.set(mx, my, mz);
            if (isHoveredMid) m.scale.setScalar(1.35);
            this.handlesGroup.add(m);
          }
        }
      }
    }
  }

  private rebuildSlopeOverlay(): void {
    this.clearGroup(this.slopeGroup);
    this.slopeGroup.visible = this.showSlopeColors;
    if (!this.showSlopeColors) return;
    this.slopeOverlayBuiltAtVersion = this.editStore.getVersion();
    this.slopeOverlayTileKey = this.activeTileKey;
    this.slopeOverlayDirty = false;

    // Batch all road slope quads into 4 merged BufferGeometries (4 draw calls total instead of 1000+)
    const buckets: Array<{ pos: number[]; idx: number[] }> = [
      { pos: [], idx: [] },
      { pos: [], idx: [] },
      { pos: [], idx: [] },
      { pos: [], idx: [] },
    ];

    for (let ri = 0; ri < this.cachedRoads.length; ri++) {
      const r = this.cachedRoads[ri];
      const half = (r.widthM + 0.4) * 0.5;
      for (let i = 0; i < r.points.length - 1; i++) {
        const a = r.points[i];
        const b = r.points[i + 1];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const segLen = Math.hypot(dx, dz);
        if (segLen < 0.5) continue;
        const ya = a.y ?? this.sampleTerrainY(a.x, a.z);
        const yb = b.y ?? this.sampleTerrainY(b.x, b.z);
        const slopePct = (Math.abs(yb - ya) / segLen) * 100;
        const bi = slopePct < 5 ? 0 : slopePct < 10 ? 1 : slopePct < 15 ? 2 : 3;
        const bkt = buckets[bi];
        const nx = (-dz / segLen) * half;
        const nz = (dx / segLen) * half;
        const base = bkt.pos.length / 3;
        bkt.pos.push(
          a.x + nx, ya + 0.4, a.z + nz,
          a.x - nx, ya + 0.4, a.z - nz,
          b.x + nx, yb + 0.4, b.z + nz,
          b.x - nx, yb + 0.4, b.z - nz
        );
        bkt.idx.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
      }
    }

    for (let bi = 0; bi < 4; bi++) {
      const bkt = buckets[bi];
      if (bkt.idx.length === 0) continue;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(bkt.pos, 3));
      geo.setIndex(bkt.idx);
      this.slopeGroup.add(new THREE.Mesh(geo, this.slopeMats[bi]));
    }
    void this.slopeOverlayBuiltAtVersion;
    void this.slopeOverlayTileKey;
  }

  private emitSnapshot(force: boolean): void {
    const now = performance.now();
    if (!force && now - this.lastEmitMs < 65) return;
    this.lastEmitMs = now;
    const storeVer = this.editStore.getVersion();
    if (storeVer !== this.cachedEditStoreVersion) {
      this.cachedEditStoreVersion = storeVer;
      this.cachedEditFiles = this.editStore.getAllFiles();
      this.cachedUndownloadedTiles = Array.from(this.editStore.getUndownloadedTiles());
    }
    const snapLabel = this.lastSnap.label ?? null;
    this.lastEmittedSnapLabel = snapLabel;
    this.onSnapshot({
      activeTileKey: this.activeTileKey,
      cameraX: this.targetX,
      cameraZ: this.targetZ,
      cameraY: this.targetY,
      cameraYOffsetM: this.cameraYOffsetM,
      zoomDist: this.distance,
      topDown: this.topDown,
      tool: this.tool,
      roadClass: this.roadClass,
      drawMode: this.drawMode,
      elevationOffsetM: this.elevationOffsetM,
      buildCustomWidthM: this.buildCustomWidthM,
      buildEffectiveWidthM: this.getBuildEffectiveWidthM(),
      buildSidewalkLeft: this.buildSidewalkLeft,
      buildSidewalkRight: this.buildSidewalkRight,
      buildOneway: this.buildOneway,
      buildElevationMode: this.buildElevationMode,
      demolishScope: this.demolishScope,
      snapToRoads: this.snapToRoads,
      snapAngles15: this.snapAngles15,
      snapGuides: this.snapGuides,
      buildingsVisible: this.buildingsVisible,
      heights25dEnabled: this.heights25dEnabled,
      heights25dLoaded: this.heights25dLoaded,
      heights25dLoading: this.heights25dLoading,
      heights25dMatchedCount: this.heights25dDataset?.matchedBuildings ?? 0,
      heights25dTotalCount: this.heights25dDataset?.totalBuildings ?? 0,
      heights25dYear: this.heights25dDataset?.year ?? BUILDING_HEIGHTS_25D_YEAR,
      treesVisible: this.treesVisible,
      showTileBorders: this.showTileBorders,
      showSlopeColors: this.showSlopeColors,
      showAreaLabels: this.showAreaLabels,
      hoveredArea: this.hoveredArea,
      hoveredAreaCursor: this.hoveredAreaCursor,
      hoveredRoad: this.hoveredRoad,
      selectedRoad: this.getSelectedRoad(),
      selectedNodeIndex: this.selectedNodeIndex,
      selectedSegmentRange: this.selectedSegmentRange,
      editSegmentOnly: this.editSegmentOnly,
      previewMetrics: this.lastMetrics,
      snapLabel,
      errorMessage: this.errorMessage,
      statusMessage: this.statusMessage,
      canUndo: this.editStore.canUndo(),
      canRedo: this.editStore.canRedo(),
      editFiles: this.cachedEditFiles,
      undownloadedTiles: this.cachedUndownloadedTiles,
      auditSummary: this.auditSummary,
      showPlantaUnificada: this.showPlantaUnificada,
      terrainBrushMode: this.terrainBrushMode,
      terrainBrushRadiusM: this.terrainBrushRadiusM,
      terrainBrushStrength: this.terrainBrushStrength,
      loadingTile: this.loadingTile,
      storeVersion: storeVer,
    });
  }

  dispose(): void {
    this.disposed = true;
    if (this.showPlantaUnificada) {
      this.showPlantaUnificada = false;
      this.adapter.world.setShowPlantaUnificada(false);
    }
    this.adapter.world.setUse25DBuildingHeights(true, undefined, false);
    this.adapter.world.setBuildingHeights25dDataset(null);
    this.pendingPointerMove = null;
    this.unsubscribeStore();
    this.unsubscribeTileMounted();
    this.clearAllOptimisticMeshes();
    this.pendingAsyncTileKeys.clear();
    this.clearGroup(this.bordersGroup);
    this.clearGroup(this.slopeGroup);
    this.clearGroup(this.roadHighlightGroup);
    this.clearGroup(this.areaHighlightGroup);
    this.clearGroup(this.ghostGroup);
    this.clearGroup(this.handlesGroup);
    this.clearGroup(this.guideGroup);
    this.areaCursorListeners.clear();
    this.sharedNodeHandleGeo.dispose();
    this.sharedMidHandleGeo.dispose();
    for (const m of this.slopeMats) m.dispose();
    this.brushRingMesh.geometry.dispose();
    (this.brushRingMesh.material as THREE.Material).dispose();
    this.snapRingMesh.geometry.dispose();
    (this.snapRingMesh.material as THREE.Material).dispose();
    this.matValidGhost.dispose();
    this.matInvalidGhost.dispose();
    this.matHoverRoad.dispose();
    this.matDemolishRoad.dispose();
    this.matSelectedRoad.dispose();
    this.matNodeHandle.dispose();
    this.matNodeSelected.dispose();
    this.matMidHandle.dispose();
    this.matGuideLine.dispose();
    this.matTileBorderMain.dispose();
    this.matTileBorderNbr.dispose();
    this.matAreaOutline.dispose();
    this.matAreaPoint.dispose();
    this.matOptimisticRoad.dispose();
    this.matOptimisticErase.dispose();
    this.matPreviewPillarClear.dispose();
    this.matPreviewPillarShifted.dispose();
    this.scene.remove(this.overlayGroup);
  }
}
