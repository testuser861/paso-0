import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { createAburraWorldMaterials } from '../game3d/aburraWorldMaterials';
import { AburraStreamingWorld } from '../game3d/AburraStreamingWorld';
import { LabModeController, type LabHostAdapter, type LabUiSnapshot } from '../game3d/LabModeController';
import { LabModeOverlay } from './LabModeOverlay';
import { TileStreamer } from '../world/streaming/TileStreamer';
import { ABURRA_REGIONS } from '../world/aburraConfig';
import type { AburraManifest } from '../world/streaming/types';
import { tileKeyToCenterWorld } from '../world/streaming/labTools';
import {
  resolveBuildingDetailCullDistM,
  resolveMicroDetailCullDistM,
} from '../game3d/aburraPerf';
import { createTreeSystemAsync } from '../game3d/trees/TreeSystem';

interface LabWorldViewProps {
  initialTileKey?: string;
  onExit: () => void;
}

const DEFAULT_LAB_TILE = '9_63';

/**
 * Lightweight standalone Modo Laboratorio viewport.
 * Renders ONLY terrain/roads/buildings tiles for Valle de Aburrá (tile + 8 neighbors)
 * with ZERO GameEngine, NPCs, traffic vehicles, physics, audio, or pointer lock.
 */
export const LabWorldView: React.FC<LabWorldViewProps> = ({
  initialTileKey = DEFAULT_LAB_TILE,
  onExit,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<LabModeController | null>(null);
  const [snapshot, setSnapshot] = useState<LabUiSnapshot | null>(null);
  const [manifest, setManifest] = useState<AburraManifest | null>(null);
  const [loadingLabel, setLoadingLabel] = useState<string>('Iniciando entorno de laboratorio…');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    // Guarantee cursor is unlocked and visible
    try {
      document.exitPointerLock?.();
    } catch {
      // Ignore
    }

    let disposed = false;
    let rafId = 0;

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setSize(width, height);
    renderer.shadowMap.enabled = false;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.cursor = 'default';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x9bc4e8);
    scene.fog = new THREE.Fog(0xb9d6ee, 650, 2200);

    const hemi = new THREE.HemisphereLight(0xdff0ff, 0x4b5548, 0.95);
    const sun = new THREE.DirectionalLight(0xfff4e0, 1.45);
    sun.position.set(180, 320, 140);
    scene.add(hemi, sun);

    const camera = new THREE.PerspectiveCamera(52, width / height, 0.5, 3500);

    const maxAniso = Math.min(4, renderer.capabilities.getMaxAnisotropy?.() || 1);
    const materials = createAburraWorldMaterials(maxAniso, { s3tc: false, s3tcSrgb: false });

    const streamer = new TileStreamer({
      baseUrl: '/maps/aburra',
      preset: 'medium',
      fillEmptyTiles: true,
    });

    const world = new AburraStreamingWorld({
      scene,
      streamer,
      materials,
      syncPopulationSegments: false,
      regions: ABURRA_REGIONS,
      ownsMaterials: true,
      useGeometryWorkers: true,
    });

    const treeSunDir = new THREE.Vector3().copy(sun.position).normalize();
    const treeAmbientZero = new THREE.Color(0, 0, 0);
    const treeFogFallback = new THREE.Color(0xb9d6ee);
    const syncLabTreeEnv = (timeSec: number, camPos: THREE.Vector3 = camera.position) => {
      const ts = world.getTreeSystem();
      if (!ts) return;
      let fogMode: 0 | 1 | 2 = 0;
      let fogNear = 650;
      let fogFar = 2200;
      let fogDensity = 0;
      const fogColor = treeFogFallback;
      if (scene.fog instanceof THREE.Fog) {
        fogMode = 1;
        fogColor.copy(scene.fog.color);
        fogNear = scene.fog.near;
        fogFar = scene.fog.far;
      } else if (scene.fog instanceof THREE.FogExp2) {
        fogMode = 2;
        fogColor.copy(scene.fog.color);
        fogDensity = scene.fog.density;
        fogNear = 0;
        fogFar = Math.max(400, 1.8 / Math.max(0.0001, scene.fog.density));
      } else {
        fogMode = 0;
        fogColor.setHex(0xb9d6ee);
      }
      ts.updateEnvironment({
        timeSec,
        windStrength: 0.35,
        sunDir: treeSunDir,
        sunColor: sun.color,
        sunIntensity: sun.intensity,
        hemiSkyColor: hemi.color,
        hemiGroundColor: hemi.groundColor,
        hemiIntensity: hemi.intensity,
        ambientColor: treeAmbientZero,
        ambientIntensity: 0,
        fogColor,
        fogNear,
        fogFar,
        fogDensity,
        fogMode,
        nightBlend: 0,
        cameraPos: camPos,
      });
    };

    // Build and attach the procedural TreeSystem in parallel so all Lab Mode tiles show trees
    const treeSystemPromise = createTreeSystemAsync({
      renderer,
      maxAnisotropy: maxAniso,
    })
      .then((ts) => {
        if (disposed) {
          ts.dispose();
          return;
        }
        world.attachTreeSystem(ts, true);
        ts.setShadowsEnabled(false);
        syncLabTreeEnv(performance.now() * 0.001);
        world.updateTrees(camera, performance.now());
      })
      .catch((err) => {
        console.warn('[Lab] No se pudo inicializar TreeSystem:', err);
      });

    const hostAdapter: LabHostAdapter = {
      streamer,
      world,
      getRoadMode: () => world.getRoadMode(),
      setRoadMode: (mode) => world.setRoadMode(mode),
      setBuildingsVisible: (v) => world.setBuildingsVisible(v),
      setTreesVisible: (v) => world.setTreesVisible(v),
      rebuildAffectedTiles: (keys, options) => world.rebuildAffectedTiles(keys, options),
      onTileMounted: (listener) => world.onTileMounted(listener),
      auditTileForLab: (key) => world.auditTileForLab(key),
      setShowInvariantColors: (show) => world.setShowInvariantColors(show),
      focusAndLoadTileWithNeighbors: (key) => world.focusAndLoadTileWithNeighbors(key),
      getActiveCamera: () => camera,
      renderDiagnosticFrame: () => {
        const now = performance.now();
        syncLabTreeEnv(now * 0.001, camera.position);
        world.updateTrees(camera, now);
        renderer.render(scene, camera);
        return renderer.domElement;
      },
      renderZenitalDiagnosticFrame: (centerX, centerY, centerZ, spanM, sizePx) => {
        const half = Math.max(40, spanM * 0.5);
        const ortho = new THREE.OrthographicCamera(-half, half, half, -half, 1, 2000);
        // Align north (-Z) straight up on screen to match Google Maps satellite orientation
        ortho.up.set(0, 0, -1);
        ortho.position.set(centerX, centerY + 800, centerZ);
        ortho.lookAt(centerX, centerY, centerZ);
        ortho.updateProjectionMatrix();
        ortho.updateMatrixWorld(true);

        const prevFog = scene.fog;
        const prevPixelRatio = renderer.getPixelRatio();
        const prevSize = new THREE.Vector2();
        renderer.getSize(prevSize);

        const snapCanvas = document.createElement('canvas');
        snapCanvas.width = sizePx;
        snapCanvas.height = sizePx;
        const snapCtx = snapCanvas.getContext('2d');
        if (!snapCtx) return null;

        try {
          const now = performance.now();
          scene.fog = null;
          syncLabTreeEnv(now * 0.001, ortho.position);
          world.updateTrees(ortho, now);
          renderer.setPixelRatio(1);
          renderer.setSize(sizePx, sizePx, false);
          renderer.render(scene, ortho);
          snapCtx.drawImage(renderer.domElement, 0, 0, sizePx, sizePx);
        } finally {
          const now = performance.now();
          scene.fog = prevFog;
          syncLabTreeEnv(now * 0.001, camera.position);
          world.updateTrees(camera, now);
          renderer.setPixelRatio(prevPixelRatio);
          renderer.setSize(prevSize.x, prevSize.y, false);
          renderer.render(scene, camera);
        }

        return { canvas: snapCanvas, camera: ortho };
      },
    };

    const controller = new LabModeController(scene, hostAdapter, (snap) => {
      if (!disposed) setSnapshot(snap);
    });
    controllerRef.current = controller;

    // Input wiring directly on window (zero pointer lock, zero GameEngine)
    // Only gestures that START on the WebGL canvas activate Lab tools, so clicking
    // menus, buttons, modals, or native <select> dropdowns never places/edits roads.
    const isCanvasTarget = (target: EventTarget | null): boolean => target === renderer.domElement;
    let pointerDownOnCanvas = false;

    const onPointerDown = (e: PointerEvent) => {
      if (!isCanvasTarget(e.target)) {
        pointerDownOnCanvas = false;
        return;
      }
      pointerDownOnCanvas = true;
      controller.handlePointerDown(e);
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!pointerDownOnCanvas && !isCanvasTarget(e.target)) {
        controller.clearAreaHover();
        return;
      }
      controller.handlePointerMove(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (!pointerDownOnCanvas) return;
      pointerDownOnCanvas = false;
      controller.handlePointerUp(e);
    };
    const onPointerCancel = () => {
      pointerDownOnCanvas = false;
      controller.clearAreaHover();
    };
    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 1 && isCanvasTarget(e.target)) e.preventDefault();
    };
    const onWheel = (e: WheelEvent) => {
      if (!isCanvasTarget(e.target)) return;
      controller.handleWheel(e);
    };
    const onKeyDown = (e: KeyboardEvent) => controller.handleKeyDown(e);
    const onKeyUp = (e: KeyboardEvent) => controller.handleKeyUp(e);
    const onContextMenu = (e: MouseEvent) => {
      if (isCanvasTarget(e.target)) e.preventDefault();
    };
    const onResize = () => {
      const w = container.clientWidth || window.innerWidth;
      const h = container.clientHeight || window.innerHeight;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };

    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('blur', onPointerCancel);
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('wheel', onWheel, { passive: true });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('resize', onResize);

    // Boot ONLY manifest + graph + focused tile & 8 neighbors
    void (async () => {
      try {
        setLoadingLabel('Cargando manifiesto del mapa…');
        const loadedManifest = await streamer.loadManifest();
        if (disposed) return;
        setManifest(loadedManifest);

        setLoadingLabel('Cargando grafo vial…');
        const graph = await streamer.loadGraph();
        if (disposed) return;
        world.setGeometryGraph(graph);

        const targetKey = loadedManifest.tiles[initialTileKey]
          ? initialTileKey
          : Object.keys(loadedManifest.tiles)[0] ?? DEFAULT_LAB_TILE;
        const center = tileKeyToCenterWorld(targetKey, loadedManifest) ?? { centerX: 0, centerZ: 0 };

        setLoadingLabel(`Cargando tile ${targetKey} y sus 8 vecinos…`);
        streamer.update(center.centerX, center.centerZ, 0, 0, false);
        await streamer.waitForIdle();
        if (disposed) return;

        world.syncFromStreamer(center.centerX, center.centerZ);
        for (let i = 0; i < 24; i++) {
          const built = world.flushBuildQueue(2, 20);
          if (world.getStats().queuedBuilds === 0 && built === 0) break;
          await new Promise<void>((r) => requestAnimationFrame(() => r()));
          if (disposed) return;
        }

        await controller.enter(center.centerX, center.centerZ);
        await treeSystemPromise;
        if (disposed) return;
        const nowBoot = performance.now();
        syncLabTreeEnv(nowBoot * 0.001, camera.position);
        world.updateTrees(camera, nowBoot);
        if (!disposed) setLoadingLabel('');
      } catch (err) {
        if (!disposed) {
          setErrorMsg(err instanceof Error ? err.message : 'No se pudo cargar el Modo Laboratorio.');
          setLoadingLabel('');
        }
      }
    })();

    let lastTime = performance.now();
    let lastStreamX = Number.NaN;
    let lastStreamZ = Number.NaN;
    let lastStreamSyncMs = 0;
    const tick = () => {
      if (disposed) return;
      rafId = requestAnimationFrame(tick);
      const now = performance.now();
      const dt = Math.min(0.08, Math.max(0.001, (now - lastTime) * 0.001));
      lastTime = now;

      controller.updateCamera(camera, dt);
      const target = controller.getCameraTarget();
      if (streamer.getManifest()) {
        const movedSq =
          Number.isNaN(lastStreamX)
            ? Infinity
            : (target.x - lastStreamX) * (target.x - lastStreamX) +
              (target.z - lastStreamZ) * (target.z - lastStreamZ);
        const queued = world.getStats().queuedBuilds;
        if (movedSq >= 16 || now - lastStreamSyncMs >= 450) {
          lastStreamX = target.x;
          lastStreamZ = target.z;
          lastStreamSyncMs = now;
          streamer.update(target.x, target.z, 0, 0, false);
          world.syncFromStreamer(target.x, target.z);
        }
        if (queued > 0) {
          // Keep build budget well below 16ms so streaming never stalls camera responsiveness
          world.flushBuildQueue(2, 6);
        }
        const tileSize = streamer.getManifest()?.tileSize ?? 500;
        const tileHalfDiag = tileSize * Math.SQRT1_2;
        const detailCullDistM = resolveMicroDetailCullDistM('medium', 1, 0.75);
        const buildingDetailCullDistM =
          resolveBuildingDetailCullDistM('medium', 1, 0.75) + tileHalfDiag;
        const furnitureCullDistM = 280 + tileHalfDiag;
        world.updateDetailCulling(
          target.x,
          target.z,
          detailCullDistM,
          furnitureCullDistM,
          120 + tileHalfDiag,
          buildingDetailCullDistM
        );
      }
      syncLabTreeEnv(now * 0.001, camera.position);
      world.updateTrees(camera, now);
      renderer.render(scene, camera);
    };
    rafId = requestAnimationFrame(tick);

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('blur', onPointerCancel);
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('resize', onResize);
      controller.dispose();
      controllerRef.current = null;
      world.dispose();
      streamer.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [initialTileKey]);

  return (
    <div
      ref={containerRef}
      data-testid="lab-world-standalone"
      className="fixed inset-0 w-screen h-screen overflow-hidden bg-[#0a0f18]"
      style={{ cursor: 'default' }}
    >
      {loadingLabel && (
        <div className="fixed inset-0 z-[80] flex flex-col items-center justify-center bg-[#080d16]/90 text-[#f4f1ea] gap-3">
          <div className="w-8 h-8 border-2 border-cyan-400 border-t-transparent rounded-full animate-spin" />
          <div className="text-sm font-bold text-cyan-200">{loadingLabel}</div>
          <div className="text-[11px] text-white/60">Entorno ligero de desarrollo · Sin NPCs, vehículos ni física</div>
        </div>
      )}

      {errorMsg && (
        <div className="fixed inset-0 z-[85] flex flex-col items-center justify-center bg-[#080d16]/95 text-[#f4f1ea] gap-3 p-6">
          <div className="text-sm font-bold text-rose-300">{errorMsg}</div>
          <button
            type="button"
            onClick={onExit}
            className="px-4 py-2 rounded bg-cyan-600 hover:bg-cyan-500 text-xs font-bold cursor-pointer"
          >
            Volver al menú
          </button>
        </div>
      )}

      {!loadingLabel && controllerRef.current && snapshot && (
        <LabModeOverlay
          controller={controllerRef.current}
          snapshot={snapshot}
          manifest={manifest}
          onExit={onExit}
        />
      )}
    </div>
  );
};
