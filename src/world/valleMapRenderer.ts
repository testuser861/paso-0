import {
  estimateSyntheticTileGameY,
  generateOverviewSyntheticRoadSegments,
  isOuterMountainRingTile,
  MOUNTAIN_RING_TILES,
} from './streaming/proceduralTileGenerator';
import type { TileData } from './streaming/types';
import {
  buildVisibleZoneLabels,
  type ValleOverviewData,
  type ZoneLabelPoint,
} from './valleMapData';

export const ROAD_COLORS = [
  '#d99a32', // 0 trunk
  '#d7e0ec', // 1 primary / secondary
  '#a5b3c6', // 2 tertiary
  '#6c7b92', // 3 residential
  '#49566a', // 4 service
  '#3c485a', // 5 pedestrian
] as const;

const OVERVIEW_MAX_SIDE = 2048;
const TILE_BITMAP_PX = 256;
const MAX_TILE_BITMAP_CACHE = 180;
const MAX_TEXT_WIDTH_CACHE = 512;

export interface CachedOverviewBitmap {
  canvas: HTMLCanvasElement;
  minX: number;
  minZ: number;
  worldW: number;
  worldH: number;
}

const overviewBitmapCache = new WeakMap<ValleOverviewData, CachedOverviewBitmap>();
const tileBitmapCache = new Map<string, HTMLCanvasElement>();
const textWidthCache = new Map<string, number>();

let cachedLabelKey = '';
let cachedZoneLabels: ZoneLabelPoint[] = [];

/**
 * Pre-renders the entire Valle de Aburrá coverage, built-up density, and road graph
 * into a single offscreen canvas once so overview panning/zooming runs in O(1) drawImage.
 */
export function getOrBakeOverviewBitmap(overview: ValleOverviewData): CachedOverviewBitmap {
  const existing = overviewBitmapCache.get(overview);
  if (existing) return existing;

  const { manifest, roadBuckets, minX, minZ, maxX, maxZ } = overview;
  const worldW = maxX - minX;
  const worldH = maxZ - minZ;
  const scale = OVERVIEW_MAX_SIDE / Math.max(worldW, worldH);
  const width = Math.max(1, Math.round(worldW * scale));
  const height = Math.max(1, Math.round(worldH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });

  if (ctx) {
    ctx.fillStyle = '#111720';
    ctx.fillRect(0, 0, width, height);

    // Subtle tile coverage & density backdrop
    const tileSize = manifest.tileSize;
    const gridMinX = manifest.gridOriginXZ.minX;
    const gridMinZ = manifest.gridOriginXZ.minZ;
    const tileWpx = tileSize * scale;

    // Outer Andean mountain cordillera ring (shaded from dark foothill green to high granite peaks)
    for (let iz = -MOUNTAIN_RING_TILES; iz < manifest.rows + MOUNTAIN_RING_TILES; iz++) {
      const sy = (gridMinZ + iz * tileSize - minZ) * scale;
      for (let ix = -MOUNTAIN_RING_TILES; ix < manifest.cols + MOUNTAIN_RING_TILES; ix++) {
        if (!isOuterMountainRingTile(ix, iz, manifest)) continue;
        const sx = (gridMinX + ix * tileSize - minX) * scale;
        const estY = estimateSyntheticTileGameY(ix + 0.5, iz + 0.5, manifest);
        const hNorm = Math.max(0, Math.min(1, (estY - 900) / 2100));
        const r = Math.round(24 + hNorm * 68);
        const g = Math.round(42 + hNorm * 52);
        const b = Math.round(33 + hNorm * 66);
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fillRect(sx, sy, tileWpx + 0.8, tileWpx + 0.8);
      }
    }

    // Synthetic full-rectangle backdrop (fills unbaked gaps seamlessly)
    ctx.fillStyle = '#14201b';
    ctx.beginPath();
    for (let iz = 0; iz < manifest.rows; iz++) {
      const sy = (gridMinZ + iz * tileSize - minZ) * scale;
      for (let ix = 0; ix < manifest.cols; ix++) {
        if (manifest.tiles[`${ix}_${iz}`]) continue;
        const sx = (gridMinX + ix * tileSize - minX) * scale;
        ctx.rect(sx, sy, tileWpx + 0.5, tileWpx + 0.5);
      }
    }
    ctx.fill();

    // Baked tile coverage backdrop
    ctx.fillStyle = '#161f2c';
    ctx.beginPath();
    for (let iz = 0; iz < manifest.rows; iz++) {
      const sy = (gridMinZ + iz * tileSize - minZ) * scale;
      for (let ix = 0; ix < manifest.cols; ix++) {
        if (!manifest.tiles[`${ix}_${iz}`]) continue;
        const sx = (gridMinX + ix * tileSize - minX) * scale;
        ctx.rect(sx, sy, tileWpx + 0.5, tileWpx + 0.5);
      }
    }
    ctx.fill();

    // Density buckets (4 alpha steps to minimize fillStyle state changes)
    const densityBuckets = [
      { alpha: 'rgba(46, 57, 74, 0.14)', rects: [] as number[] },
      { alpha: 'rgba(46, 57, 74, 0.24)', rects: [] as number[] },
      { alpha: 'rgba(46, 57, 74, 0.34)', rects: [] as number[] },
      { alpha: 'rgba(46, 57, 74, 0.44)', rects: [] as number[] },
    ];
    for (let iz = 0; iz < manifest.rows; iz++) {
      const sy = (gridMinZ + iz * tileSize - minZ) * scale;
      for (let ix = 0; ix < manifest.cols; ix++) {
        const meta = manifest.tiles[`${ix}_${iz}`];
        if (!meta || meta.buildings <= 0) continue;
        const sx = (gridMinX + ix * tileSize - minX) * scale;
        const b =
          meta.buildings > 900 ? 3 : meta.buildings > 450 ? 2 : meta.buildings > 150 ? 1 : 0;
        densityBuckets[b].rects.push(sx, sy);
      }
    }
    for (let b = 0; b < densityBuckets.length; b++) {
      const rects = densityBuckets[b].rects;
      if (rects.length === 0) continue;
      ctx.fillStyle = densityBuckets[b].alpha;
      ctx.beginPath();
      for (let i = 0; i < rects.length; i += 2) {
        ctx.rect(rects[i], rects[i + 1], tileWpx + 0.5, tileWpx + 0.5);
      }
      ctx.fill();
    }

    // Complete valley road network (batched in one path per class)
    if (roadBuckets) {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // Dark casing for trunk & primary roads
      for (let cls = 1; cls >= 0; cls--) {
        const arr = roadBuckets[cls];
        if (arr.length === 0) continue;
        ctx.beginPath();
        for (let i = 0; i < arr.length; i += 4) {
          const x0 = (arr[i] - minX) * scale;
          const y0 = (arr[i + 1] - minZ) * scale;
          const x1 = (arr[i + 2] - minX) * scale;
          const y1 = (arr[i + 3] - minZ) * scale;
          if (Math.abs(x1 - x0) + Math.abs(y1 - y0) < 0.25) continue;
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
        }
        ctx.strokeStyle = '#0a0e14';
        ctx.lineWidth = cls === 0 ? 3.2 : 2.1;
        ctx.stroke();
      }

      // Fills for residential (3) down to trunk (0)
      for (let cls = 3; cls >= 0; cls--) {
        const arr = roadBuckets[cls];
        if (arr.length === 0) continue;
        const minSeg = cls >= 3 ? 0.65 : cls === 2 ? 0.45 : 0.25;
        ctx.beginPath();
        for (let i = 0; i < arr.length; i += 4) {
          const x0 = (arr[i] - minX) * scale;
          const y0 = (arr[i + 1] - minZ) * scale;
          const x1 = (arr[i + 2] - minX) * scale;
          const y1 = (arr[i + 3] - minZ) * scale;
          if (Math.abs(x1 - x0) + Math.abs(y1 - y0) < minSeg) continue;
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
        }
        ctx.strokeStyle = cls === 3 ? 'rgba(108, 123, 146, 0.65)' : ROAD_COLORS[cls];
        ctx.lineWidth = cls === 0 ? 1.9 : cls === 1 ? 1.25 : cls === 2 ? 0.85 : 0.55;
        ctx.stroke();
      }
    }

    // Connected procedural road network filling unbaked synthetic slots
    const synthRoads = generateOverviewSyntheticRoadSegments(manifest);
    if (synthRoads.unpaved.length > 0 || synthRoads.paved.length > 0) {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const strokeFlatSegs = (arr: Float32Array, color: string, widthPx: number) => {
        if (arr.length === 0) return;
        ctx.beginPath();
        for (let i = 0; i < arr.length; i += 4) {
          const x0 = (arr[i] - minX) * scale;
          const y0 = (arr[i + 1] - minZ) * scale;
          const x1 = (arr[i + 2] - minX) * scale;
          const y1 = (arr[i + 3] - minZ) * scale;
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
        }
        ctx.strokeStyle = color;
        ctx.lineWidth = widthPx;
        ctx.stroke();
      };
      strokeFlatSegs(synthRoads.unpaved, 'rgba(138, 106, 67, 0.72)', 0.9);
      strokeFlatSegs(synthRoads.paved, 'rgba(108, 123, 146, 0.85)', 1.1);
    }
  }

  const baked: CachedOverviewBitmap = { canvas, minX, minZ, worldW, worldH };
  overviewBitmapCache.set(overview, baked);
  return baked;
}

/**
 * Draws a tile's vector geometry using batched Canvas2D paths (1 path per style),
 * reducing draw calls by ~100x on dense Medellín tiles.
 */
export function drawTileVectorsBatched(
  ctx: CanvasRenderingContext2D,
  tile: TileData,
  tileSize: number,
  originWorldX: number,
  originWorldZ: number,
  pxPerM: number,
  offsetX: number,
  offsetY: number,
  showBuildings: boolean,
  detailedStroke: boolean
): void {
  const tcx = tile.centerX;
  const tcz = tile.centerZ;
  const baseDx = tcx - originWorldX;
  const baseDz = tcz - originWorldZ;

  // Tile background
  ctx.fillStyle = tile.isSynthetic ? '#121c18' : '#111720';
  ctx.fillRect(
    offsetX + (tcx - tileSize * 0.5 - originWorldX) * pxPerM,
    offsetY + (tcz - tileSize * 0.5 - originWorldZ) * pxPerM,
    tileSize * pxPerM + 0.6,
    tileSize * pxPerM + 0.6
  );

  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // 1. Green areas & plazas (batched by kind)
  const greenGroups: [number[][], number[][], number[][]] = [[], [], []];
  for (let i = 0; i < tile.green.length; i++) {
    const g = tile.green[i];
    if (g.ptsDm.length < 6) continue;
    const bucket = g.kind === 0 ? 0 : g.kind === 2 ? 2 : 1;
    greenGroups[bucket].push(g.ptsDm as unknown as number[]);
  }
  const plazas = tile.plazas ?? [];
  for (let i = 0; i < plazas.length; i++) {
    if (plazas[i].ptsDm.length >= 6) {
      greenGroups[0].push(plazas[i].ptsDm as unknown as number[]);
    }
  }
  const greenFills = ['#252e3a', '#1b3429', '#1a4231'];
  const greenStrokes = ['#3e4c60', '#29503d', '#2f6d52'];
  for (let b = 0; b < 3; b++) {
    const group = greenGroups[b];
    if (group.length === 0) continue;
    ctx.beginPath();
    for (let i = 0; i < group.length; i++) {
      const pts = group[i];
      ctx.moveTo(
        offsetX + (baseDx + pts[0] * 0.1) * pxPerM,
        offsetY + (baseDz + pts[1] * 0.1) * pxPerM
      );
      for (let k = 2; k < pts.length - 1; k += 2) {
        ctx.lineTo(
          offsetX + (baseDx + pts[k] * 0.1) * pxPerM,
          offsetY + (baseDz + pts[k + 1] * 0.1) * pxPerM
        );
      }
      ctx.closePath();
    }
    ctx.fillStyle = greenFills[b];
    ctx.fill();
    ctx.strokeStyle = greenStrokes[b];
    ctx.lineWidth = detailedStroke ? 0.9 : 0.7;
    ctx.stroke();
  }

  // 2. Waterways (polygons batched; lines stroked by rough width bucket)
  if (tile.water.length > 0) {
    let hasPoly = false;
    ctx.beginPath();
    for (let i = 0; i < tile.water.length; i++) {
      const w = tile.water[i];
      const pts = w.ptsDm;
      if (!w.isPolygon || pts.length < 6) continue;
      hasPoly = true;
      ctx.moveTo(
        offsetX + (baseDx + pts[0] * 0.1) * pxPerM,
        offsetY + (baseDz + pts[1] * 0.1) * pxPerM
      );
      for (let k = 2; k < pts.length - 1; k += 2) {
        ctx.lineTo(
          offsetX + (baseDx + pts[k] * 0.1) * pxPerM,
          offsetY + (baseDz + pts[k + 1] * 0.1) * pxPerM
        );
      }
      ctx.closePath();
    }
    if (hasPoly) {
      ctx.fillStyle = '#10445c';
      ctx.fill();
      ctx.strokeStyle = '#0b2535';
      ctx.lineWidth = 1.1;
      ctx.stroke();
    }

    for (let i = 0; i < tile.water.length; i++) {
      const w = tile.water[i];
      const pts = w.ptsDm;
      if (w.isPolygon || pts.length < 4) continue;
      ctx.beginPath();
      ctx.moveTo(
        offsetX + (baseDx + pts[0] * 0.1) * pxPerM,
        offsetY + (baseDz + pts[1] * 0.1) * pxPerM
      );
      for (let k = 2; k < pts.length - 1; k += 2) {
        ctx.lineTo(
          offsetX + (baseDx + pts[k] * 0.1) * pxPerM,
          offsetY + (baseDz + pts[k + 1] * 0.1) * pxPerM
        );
      }
      const widthM = Math.max(2, w.widthDm * 0.1);
      ctx.strokeStyle = '#0b2535';
      ctx.lineWidth = Math.max(2.0, (widthM + 3) * pxPerM);
      ctx.stroke();
      ctx.strokeStyle = '#10445c';
      ctx.lineWidth = Math.max(1.2, widthM * pxPerM);
      ctx.stroke();
    }
  }

  // 3. Roads — batched by roadClass (casing then fill)
  const roadsByClass: [number[], number[], number[], number[], number[], number[]] = [
    [],
    [],
    [],
    [],
    [],
    [],
  ];
  for (let i = 0; i < tile.renderRoads.length; i++) {
    const r = tile.renderRoads[i];
    if (r.ptsDm.length >= 4 && r.roadClass >= 0 && r.roadClass <= 5) {
      roadsByClass[r.roadClass].push(i);
    }
  }

  const classWidthsM = [14, 10, 7, 5.5, 3.8, 2.4];

  // Casing pass
  const maxCasingClass = detailedStroke ? 4 : 3;
  ctx.strokeStyle = '#0a0e14';
  for (let cls = maxCasingClass; cls >= 0; cls--) {
    const indices = roadsByClass[cls];
    if (indices.length === 0) continue;
    ctx.beginPath();
    for (let j = 0; j < indices.length; j++) {
      const pts = tile.renderRoads[indices[j]].ptsDm;
      ctx.moveTo(
        offsetX + (baseDx + pts[0] * 0.1) * pxPerM,
        offsetY + (baseDz + pts[1] * 0.1) * pxPerM
      );
      for (let k = 2; k < pts.length - 1; k += 2) {
        ctx.lineTo(
          offsetX + (baseDx + pts[k] * 0.1) * pxPerM,
          offsetY + (baseDz + pts[k + 1] * 0.1) * pxPerM
        );
      }
    }
    ctx.lineWidth = Math.max(1.6, classWidthsM[cls] * pxPerM + 2.0);
    ctx.stroke();
  }

  // Fill pass (unpaved dirt roads tinted warm earth ochre)
  const maxFillClass = detailedStroke ? 5 : 4;
  for (let cls = maxFillClass; cls >= 0; cls--) {
    const indices = roadsByClass[cls];
    if (indices.length === 0) continue;
    const pavedIdx: number[] = [];
    const unpavedIdx: number[] = [];
    for (let j = 0; j < indices.length; j++) {
      if (tile.renderRoads[indices[j]].unpaved) unpavedIdx.push(indices[j]);
      else pavedIdx.push(indices[j]);
    }
    const drawGroup = (grp: number[], color: string) => {
      if (grp.length === 0) return;
      ctx.beginPath();
      for (let j = 0; j < grp.length; j++) {
        const pts = tile.renderRoads[grp[j]].ptsDm;
        ctx.moveTo(
          offsetX + (baseDx + pts[0] * 0.1) * pxPerM,
          offsetY + (baseDz + pts[1] * 0.1) * pxPerM
        );
        for (let k = 2; k < pts.length - 1; k += 2) {
          ctx.lineTo(
            offsetX + (baseDx + pts[k] * 0.1) * pxPerM,
            offsetY + (baseDz + pts[k + 1] * 0.1) * pxPerM
          );
        }
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(0.85, classWidthsM[cls] * pxPerM);
      ctx.stroke();
    };
    drawGroup(unpavedIdx, '#b08857');
    drawGroup(pavedIdx, ROAD_COLORS[cls]);

    if (cls === 0 && pavedIdx.length > 0) {
      ctx.save();
      ctx.setLineDash([6, 6]);
      ctx.strokeStyle = 'rgba(255, 250, 235, 0.55)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
    }
  }

  // 4. Metro / Tram / Metrocable lines (batched)
  if (tile.rail.length > 0) {
    ctx.beginPath();
    for (let i = 0; i < tile.rail.length; i++) {
      const pts = tile.rail[i].ptsDm;
      if (pts.length < 4) continue;
      ctx.moveTo(
        offsetX + (baseDx + pts[0] * 0.1) * pxPerM,
        offsetY + (baseDz + pts[1] * 0.1) * pxPerM
      );
      for (let k = 2; k < pts.length - 1; k += 2) {
        ctx.lineTo(
          offsetX + (baseDx + pts[k] * 0.1) * pxPerM,
          offsetY + (baseDz + pts[k + 1] * 0.1) * pxPerM
        );
      }
    }
    ctx.strokeStyle = 'rgba(34, 197, 94, 0.72)';
    ctx.lineWidth = Math.max(1.3, 2.2 * Math.min(1.4, pxPerM));
    ctx.stroke();
  }

  // 5. Building footprints (batched into 3 buckets: normal, style 2, landmark)
  if (showBuildings && tile.buildings.length > 0) {
    const bNormal: number[] = [];
    const bMid: number[] = [];
    const bLandmark: number[] = [];
    for (let i = 0; i < tile.buildings.length; i++) {
      const b = tile.buildings[i];
      if (b.polyDm.length < 6) continue;
      const isLandmark = b.styleCode === 3 || b.styleCode === 5 || Boolean(b.name && b.name.length > 3);
      if (isLandmark) bLandmark.push(i);
      else if (b.styleCode === 2) bMid.push(i);
      else bNormal.push(i);
    }

    const strokeNormal = detailedStroke && pxPerM >= 0.35;
    const drawBuildingBucket = (
      indices: number[],
      fillStyle: string,
      strokeStyle: string | null,
      lineWidth: number
    ) => {
      if (indices.length === 0) return;
      ctx.beginPath();
      for (let j = 0; j < indices.length; j++) {
        const pts = tile.buildings[indices[j]].polyDm;
        ctx.moveTo(
          offsetX + (baseDx + pts[0] * 0.1) * pxPerM,
          offsetY + (baseDz + pts[1] * 0.1) * pxPerM
        );
        for (let k = 2; k < pts.length - 1; k += 2) {
          ctx.lineTo(
            offsetX + (baseDx + pts[k] * 0.1) * pxPerM,
            offsetY + (baseDz + pts[k + 1] * 0.1) * pxPerM
          );
        }
        ctx.closePath();
      }
      ctx.fillStyle = fillStyle;
      ctx.fill();
      if (strokeStyle) {
        ctx.strokeStyle = strokeStyle;
        ctx.lineWidth = lineWidth;
        ctx.stroke();
      }
    };

    drawBuildingBucket(bNormal, '#2c3747', strokeNormal ? '#415068' : null, 0.6);
    drawBuildingBucket(bMid, '#364357', strokeNormal ? '#415068' : null, 0.6);
    drawBuildingBucket(bLandmark, '#4b4538', '#c9973b', detailedStroke ? 1.0 : 0.75);
  }
}

export function getCachedTileBitmap(id: string, showBuildings: boolean): HTMLCanvasElement | null {
  const key = `${id}:${showBuildings ? 1 : 0}`;
  const hit = tileBitmapCache.get(key);
  if (!hit) return null;
  // Touch LRU
  tileBitmapCache.delete(key);
  tileBitmapCache.set(key, hit);
  return hit;
}

export function rasterizeTileBitmap(
  id: string,
  tile: TileData,
  tileSize: number,
  showBuildings: boolean
): HTMLCanvasElement {
  const key = `${id}:${showBuildings ? 1 : 0}`;
  const existing = tileBitmapCache.get(key);
  if (existing) return existing;

  const canvas = document.createElement('canvas');
  canvas.width = TILE_BITMAP_PX;
  canvas.height = TILE_BITMAP_PX;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (ctx) {
    const pxPerM = TILE_BITMAP_PX / tileSize;
    drawTileVectorsBatched(
      ctx,
      tile,
      tileSize,
      tile.centerX - tileSize * 0.5,
      tile.centerZ - tileSize * 0.5,
      pxPerM,
      0,
      0,
      showBuildings,
      false
    );
  }

  tileBitmapCache.set(key, canvas);
  while (tileBitmapCache.size > MAX_TILE_BITMAP_CACHE) {
    const oldest = tileBitmapCache.keys().next().value;
    if (oldest === undefined) break;
    tileBitmapCache.delete(oldest);
  }
  return canvas;
}

/**
 * Memoizes zone/barrio/metro label extraction so panning across the same visible
 * tile set skips scanning boundaryGrids every frame.
 */
export function getCachedVisibleZoneLabels(
  visibleIds: string[],
  tiles: ReadonlyArray<TileData>,
  manifest: ValleOverviewData['manifest'],
  includeLandmarks: boolean
): ZoneLabelPoint[] {
  const key = `${includeLandmarks ? 1 : 0}|${visibleIds.join(',')}`;
  if (key === cachedLabelKey) return cachedZoneLabels;
  cachedLabelKey = key;
  cachedZoneLabels = buildVisibleZoneLabels(tiles, manifest, includeLandmarks);
  return cachedZoneLabels;
}

export function getCachedTextWidth(
  ctx: CanvasRenderingContext2D,
  font: string,
  text: string
): number {
  const key = `${font}|${text}`;
  const hit = textWidthCache.get(key);
  if (hit !== undefined) return hit;
  const w = ctx.measureText(text).width;
  if (textWidthCache.size >= MAX_TEXT_WIDTH_CACHE) {
    const oldest = textWidthCache.keys().next().value;
    if (oldest !== undefined) textWidthCache.delete(oldest);
  }
  textWidthCache.set(key, w);
  return w;
}
