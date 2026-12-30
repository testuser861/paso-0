import * as THREE from 'three';
import { createSeededRng, type FoliageAtlasSlot } from './treeSpecies';

export const FOLIAGE_ATLAS_SIZE = 1024;
export const FOLIAGE_ATLAS_COLS = 4;
export const FOLIAGE_ATLAS_ROWS = 2;
export const FOLIAGE_CELL_W = FOLIAGE_ATLAS_SIZE / FOLIAGE_ATLAS_COLS; // 256
export const FOLIAGE_CELL_H = FOLIAGE_ATLAS_SIZE / FOLIAGE_ATLAS_ROWS; // 512 -> draw square 256x256 centered inside each slot? Better: 4x2 of 256x512 wastes half; let's use square UV padding inside 256x256 cell top/bottom! Wait: use 4x2 = 256x256 with 1024x512 OR 4x4 grid!

/**
 * Returns UV bounds [u0, v0, u1, v1] inside the 1024x1024 foliage atlas.
 * Laid out as 4 columns x 2 rows where the bottom half is mirrored/unused vertically?
 * Better: pack 8 slots as 4x2 square cells inside the 1024x512 upper region? No — use 4 columns x 2 rows
 * mapped cleanly to [0..1]x[0..1] (each 256x512 cell draws foliage at crisp 256x256 aspect-fitted or
 * 4x2 full 256x512 with palm fronds elongated naturally!). Actually a 4x4 grid of 256x256 would stay square
 * — we map slots 0..7 to a 4x2 layout of square 256x512? No: in UV space, draw each cluster filling the
 * full 256x512 cell? Let's keep aspect 1:1 by placing the 8 square 256x256 cells in rows 0..1 (4×2) of a
 * 1024×512? Requirement specifically asks for "atlas de 1024 px con 4 tipos de manojo de hojas y 2 de flores, con mipmaps".
 * Packing 4×2 in a 1024×1024 with each slot drawn twice or padded cleanly gives mipmap bleed immunity — even better,
 * a 3×3 grid of 341px or 4×2 with vertical aspect 1:2 where each cluster fills the whole cell cleanly.
 * Actually 4 cols × 2 rows in 1024×1024 where every slot fills its cell gives zero wasted VRAM and exact 1024×1024!
 * To avoid squashing, we draw into each 256×512 cell centered with aspect 1:1 (only palm fronds & narrow leaves use height!).
 */
export function getFoliageAtlasUvRect(slot: FoliageAtlasSlot): [number, number, number, number] {
  const col = slot % FOLIAGE_ATLAS_COLS;
  const row = Math.floor(slot / FOLIAGE_ATLAS_COLS); // 0 = top row, 1 = bottom row
  // Inset by 4 px to eliminate mipmap neighbor bleeding
  const padU = 4 / FOLIAGE_ATLAS_SIZE;
  const padV = 4 / FOLIAGE_ATLAS_SIZE;
  const u0 = col / FOLIAGE_ATLAS_COLS + padU;
  const u1 = (col + 1) / FOLIAGE_ATLAS_COLS - padU;
  // Canvas row 0 is UV top (v = 1) when flipY = true
  const vTop = 1 - row / FOLIAGE_ATLAS_ROWS - padV;
  const vBot = 1 - (row + 1) / FOLIAGE_ATLAS_ROWS + padV;
  return [u0, vBot, u1, vTop];
}

export type WoodBarkVariant = 'broadleaf' | 'palm' | 'smooth';

/**
 * Returns mip-safe UV bounds [u0, v0, u1, v1] inside slot 7 (256x512) of the foliage atlas:
 * - 'broadleaf': longitudinal furrowed bark (top 60% of slot 7)
 * - 'palm': horizontal annular leaf-scar rings (middle-lower band)
 * - 'smooth': clean fibrous near-white strip for green guadua culms
 */
export function getWoodBarkUvRect(variant: WoodBarkVariant): [number, number, number, number] {
  const col = 3; // slot 7
  const row = 1;
  const padU = 6 / FOLIAGE_ATLAS_SIZE;
  const u0 = col / FOLIAGE_ATLAS_COLS + padU;
  const u1 = (col + 1) / FOLIAGE_ATLAS_COLS - padU;
  const oy = row * FOLIAGE_CELL_H; // 512 in canvas space
  // Canvas y in [oy, oy + 512) maps to UV v = 1 - y / FOLIAGE_ATLAS_SIZE after flipRgbaRowsVertical
  let cyTop: number;
  let cyBot: number;
  if (variant === 'broadleaf') {
    cyTop = oy + 8;
    cyBot = oy + 312;
  } else if (variant === 'palm') {
    cyTop = oy + 338;
    cyBot = oy + 444;
  } else {
    cyTop = oy + 468;
    cyBot = oy + 504;
  }
  const vTop = 1 - cyTop / FOLIAGE_ATLAS_SIZE;
  const vBot = 1 - cyBot / FOLIAGE_ATLAS_SIZE;
  return [u0, vBot, u1, vTop];
}

function drawLeafShape(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  len: number,
  wid: number,
  angle: number,
  fill: string,
  vein: string
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.quadraticCurveTo(len * 0.45, -wid * 0.68, len, 0);
  ctx.quadraticCurveTo(len * 0.45, wid * 0.68, 0, 0);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = vein;
  ctx.lineWidth = Math.max(1, wid * 0.08);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(len * 0.85, 0);
  ctx.stroke();
  ctx.restore();
}

function drawFlowerPetalCluster(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  angle: number,
  mainColor: string,
  centerColor: string,
  shadeColor: string
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);
  const petals = 5;
  for (let p = 0; p < petals; p++) {
    const a = (p / petals) * Math.PI * 2;
    ctx.save();
    ctx.rotate(a);
    ctx.beginPath();
    ctx.ellipse(radius * 0.52, 0, radius * 0.56, radius * 0.36, 0, 0, Math.PI * 2);
    ctx.fillStyle = p % 2 === 0 ? mainColor : shadeColor;
    ctx.fill();
    ctx.restore();
  }
  ctx.beginPath();
  ctx.arc(0, 0, radius * 0.22, 0, Math.PI * 2);
  ctx.fillStyle = centerColor;
  ctx.fill();
  ctx.restore();
}

function paintSlot0BroadLeaves(ctx: CanvasRenderingContext2D, ox: number, oy: number, w: number, h: number): void {
  const rng = createSeededRng(1001);
  const cx = ox + w * 0.5;
  const cy = oy + h * 0.5;
  const shades = ['#d8e3d2', '#c2d4ba', '#eef2e8', '#b0c5a7', '#dce8d5'];
  // Dark stems inside cluster
  ctx.strokeStyle = 'rgba(130, 118, 98, 0.95)';
  ctx.lineWidth = 5;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + rng() * 0.4;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(a) * w * 0.26, cy + Math.sin(a) * h * 0.16);
    ctx.stroke();
  }
  // Dense broad overlapping leaves (neutral white-green so vertex/species color tints cleanly)
  for (let i = 0; i < 58; i++) {
    const a = rng() * Math.PI * 2;
    const dist = Math.sqrt(rng()) * 0.31;
    const lx = cx + Math.cos(a) * w * dist;
    const ly = cy + Math.sin(a) * h * dist * 0.62;
    const len = 34 + rng() * 38;
    const wid = 22 + rng() * 22;
    drawLeafShape(
      ctx,
      lx,
      ly,
      len,
      wid,
      a + (rng() - 0.5) * 1.1,
      shades[i % shades.length],
      'rgba(105, 125, 95, 0.6)'
    );
  }
}

function paintSlot1CompoundLeaves(ctx: CanvasRenderingContext2D, ox: number, oy: number, w: number, h: number): void {
  const rng = createSeededRng(2002);
  const cx = ox + w * 0.5;
  const cy = oy + h * 0.5;
  const shades = ['#d5e2d0', '#c0d2b8', '#e8efe4', '#a8bf9f'];
  // Radiating bipinnate sprays typical of Samán / Ceiba
  for (let s = 0; s < 11; s++) {
    const a = (s / 11) * Math.PI * 2 + (rng() - 0.5) * 0.25;
    const reach = w * (0.28 + rng() * 0.15);
    const sx = cx + Math.cos(a) * reach;
    const sy = cy + Math.sin(a) * reach * 1.15;
    ctx.strokeStyle = 'rgba(128, 120, 102, 0.9)';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(sx, sy);
    ctx.stroke();

    for (let k = 1; k <= 8; k++) {
      const t = k / 8;
      const px = cx + (sx - cx) * t;
      const py = cy + (sy - cy) * t;
      const lSize = (18 + (1 - Math.abs(t - 0.55)) * 16) * (0.85 + rng() * 0.3);
      drawLeafShape(ctx, px, py, lSize, lSize * 0.56, a + 1.05, shades[(s + k) % shades.length], 'rgba(95,115,85,0.55)');
      drawLeafShape(ctx, px, py, lSize, lSize * 0.56, a - 1.05, shades[(s + k + 1) % shades.length], 'rgba(95,115,85,0.55)');
    }
  }
}

function paintSlot2NarrowLeaves(ctx: CanvasRenderingContext2D, ox: number, oy: number, w: number, h: number): void {
  const rng = createSeededRng(3003);
  const cx = ox + w * 0.5;
  const cy = oy + h * 0.5;
  const shades = ['#d6e3d8', '#bfd2c4', '#eaf2ec', '#aac0b0'];
  // Slender hanging lanceolate leaves (urapán / eucalipto)
  for (let i = 0; i < 64; i++) {
    const a = rng() * Math.PI * 2;
    const dist = Math.sqrt(rng()) * 0.36;
    const lx = cx + Math.cos(a) * w * dist;
    const ly = cy + Math.sin(a) * h * dist * 0.82 - 12;
    const len = 54 + rng() * 52;
    const wid = 13 + rng() * 10;
    const leafAngle = Math.PI * 0.5 + (rng() - 0.5) * 1.65;
    drawLeafShape(ctx, lx, ly, len, wid, leafAngle, shades[i % shades.length], 'rgba(96,118,102,0.55)');
  }
}

function paintSlot3PalmFrond(ctx: CanvasRenderingContext2D, ox: number, oy: number, w: number, h: number): void {
  const cx = ox + w * 0.5;
  const yStart = oy + h * 0.94;
  const yEnd = oy + h * 0.05;
  const shades = ['#dce8d3', '#c1d5b4', '#e8f1e2', '#adc49e'];

  // Central rachis stem
  ctx.strokeStyle = '#9aa878';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.moveTo(cx, yStart);
  ctx.lineTo(cx, yEnd);
  ctx.stroke();

  // Symmetric pinnate leaflets fanning outward along the full frond height
  const pairs = 22;
  for (let i = 0; i < pairs; i++) {
    const t = i / (pairs - 1);
    const py = yStart + (yEnd - yStart) * t;
    const envelope = Math.sin(Math.pow(t, 0.72) * Math.PI * 0.94);
    const len = 18 + envelope * (w * 0.44);
    const wid = 13 + envelope * 11;
    const sweep = -0.35 - t * 0.65;
    drawLeafShape(ctx, cx, py, len, wid, sweep, shades[i % shades.length], 'rgba(85,108,72,0.5)');
    drawLeafShape(ctx, cx, py, len, wid, Math.PI - sweep, shades[(i + 1) % shades.length], 'rgba(85,108,72,0.5)');
  }
}

function paintSlot4YellowFlowers(ctx: CanvasRenderingContext2D, ox: number, oy: number, w: number, h: number): void {
  const rng = createSeededRng(4004);
  const cx = ox + w * 0.5;
  const cy = oy + h * 0.5;
  // Subtle green leaves behind blossoms
  for (let i = 0; i < 12; i++) {
    const a = rng() * Math.PI * 2;
    const d = rng() * 0.24;
    drawLeafShape(
      ctx,
      cx + Math.cos(a) * w * d,
      cy + Math.sin(a) * h * d * 0.58,
      30 + rng() * 20,
      18 + rng() * 12,
      a,
      '#6f8d54',
      'rgba(60,80,45,0.5)'
    );
  }
  // Abundant guayacán amarillo trumpets
  for (let i = 0; i < 42; i++) {
    const a = rng() * Math.PI * 2;
    const d = Math.sqrt(rng()) * 0.34;
    drawFlowerPetalCluster(
      ctx,
      cx + Math.cos(a) * w * d,
      cy + Math.sin(a) * h * d * 0.62,
      18 + rng() * 16,
      rng() * Math.PI * 2,
      '#f9df47',
      '#d97706',
      '#eaba14'
    );
  }
}

function paintSlot5PinkFlowers(ctx: CanvasRenderingContext2D, ox: number, oy: number, w: number, h: number): void {
  const rng = createSeededRng(5005);
  const cx = ox + w * 0.5;
  const cy = oy + h * 0.5;
  for (let i = 0; i < 12; i++) {
    const a = rng() * Math.PI * 2;
    const d = rng() * 0.24;
    drawLeafShape(
      ctx,
      cx + Math.cos(a) * w * d,
      cy + Math.sin(a) * h * d * 0.58,
      28 + rng() * 20,
      17 + rng() * 11,
      a,
      '#6c8a56',
      'rgba(60,80,45,0.5)'
    );
  }
  // Abundant guayacán rosado blossoms
  for (let i = 0; i < 44; i++) {
    const a = rng() * Math.PI * 2;
    const d = Math.sqrt(rng()) * 0.34;
    drawFlowerPetalCluster(
      ctx,
      cx + Math.cos(a) * w * d,
      cy + Math.sin(a) * h * d * 0.62,
      18 + rng() * 16,
      rng() * Math.PI * 2,
      '#f4a8c8',
      '#be185d',
      '#e578a8'
    );
  }
}

function paintSlot6FineTuft(ctx: CanvasRenderingContext2D, ox: number, oy: number, w: number, h: number): void {
  const rng = createSeededRng(6006);
  const cx = ox + w * 0.5;
  const cy = oy + h * 0.5;
  const shades = ['#d5e4cc', '#bfd3b4', '#ebf3e5', '#a9c19c'];
  for (let i = 0; i < 72; i++) {
    const a = rng() * Math.PI * 2;
    const d = Math.sqrt(rng()) * 0.33;
    drawLeafShape(
      ctx,
      cx + Math.cos(a) * w * d,
      cy + Math.sin(a) * h * d * 0.66,
      28 + rng() * 34,
      10 + rng() * 10,
      a + (rng() - 0.5) * 0.9,
      shades[i % shades.length],
      'rgba(88,112,76,0.55)'
    );
  }
}

function paintSlot7SolidWhite(ctx: CanvasRenderingContext2D, ox: number, oy: number, w: number, h: number): void {
  // Fill entire slot with a neutral warm-grey base matching mean bark tone so mipmaps never bleed harsh edges
  ctx.fillStyle = '#dcdad5';
  ctx.fillRect(ox, oy, w, h);

  // 1) Broadleaf furrowed bark band (canvas y: oy..oy+322, mip-safe UV inside oy+8..oy+312)
  // Horizontally seamless using periodic waves around 0..w so trunk UV wrapping shows zero seam.
  const imgW = w;
  const imgH = h;
  const img = ctx.createImageData(imgW, imgH);
  const d = img.data;
  const rng = createSeededRng(7701);

  const barkBase = 216;
  const ridgeCols = new Float32Array(imgW);
  for (let x = 0; x < imgW; x++) {
    const phi = (x / imgW) * Math.PI * 2;
    const coarse = Math.sin(phi * 7 + 0.4) * 0.45 + Math.cos(phi * 11 - 0.9) * 0.35;
    const fine = Math.sin(phi * 21 + 1.8) * 0.25 + Math.cos(phi * 33 + 0.3) * 0.15;
    ridgeCols[x] = coarse + fine;
  }

  for (let y = 0; y < imgH; y++) {
    for (let x = 0; x < imgW; x++) {
      const idx = (y * imgW + x) * 4;
      if (y < 322) {
        const phi = (x / imgW) * Math.PI * 2;
        const vNorm = y / 322;
        // Organic horizontal warp along vertical fissures so cracks weave like real tree bark
        const warp =
          Math.sin(vNorm * Math.PI * 10 + Math.cos(phi * 4) * 1.4) * 0.22 +
          Math.sin(vNorm * Math.PI * 22 - phi * 2) * 0.08;
        const warpedPhi = phi + warp;
        const plateA = Math.sin(warpedPhi * 9 + 0.5);
        const plateB = Math.cos(warpedPhi * 15 - 1.1 + vNorm * 6.0);
        const ridge = plateA * 0.45 + plateB * 0.35 + ridgeCols[x] * 0.28;
        // Deep crisp fissures where wave troughs pinch downward
        const fissure = Math.max(0, -plateA - 0.18) * 62 + Math.max(0, -plateB - 0.28) * 34;
        // Subtle horizontal bark plate breaks
        const plateBreak = Math.pow(Math.max(0, Math.sin(vNorm * Math.PI * 14 + Math.cos(phi * 6) * 2.1)), 12) * 28;
        // Fine woody micro-fiber grain
        const grain = (rng() - 0.5) * 14;
        const shade = Math.max(118, Math.min(254, Math.round(barkBase + ridge * 26 - fissure - plateBreak + grain)));
        // Slight warm-ridge vs cool-crevice tint while staying near-neutral for clean species tinting
        const warmth = Math.round(ridge * 5);
        d[idx] = Math.max(108, Math.min(255, shade + warmth));
        d[idx + 1] = Math.max(106, Math.min(255, shade + Math.round(warmth * 0.4)));
        d[idx + 2] = Math.max(102, Math.min(255, shade - Math.round(warmth * 0.6)));
        d[idx + 3] = 255;
      } else if (y < 332) {
        // Soft transition padding row between broadleaf bark and palm stipe
        d[idx] = 216;
        d[idx + 1] = 214;
        d[idx + 2] = 208;
        d[idx + 3] = 255;
      } else if (y < 452) {
        // 2) Palm ringed stipe band: annular horizontal leaf-scar rings + vertical fibers
        const phi = (x / imgW) * Math.PI * 2;
        const py = (y - 332) / 120;
        const ringWave = Math.sin(py * Math.PI * 16 + Math.sin(phi * 3) * 0.35);
        const scarCrevice = Math.pow(Math.max(0, -ringWave), 4) * 58;
        const ridgeLift = Math.max(0, ringWave) * 18;
        const fibers = Math.sin(phi * 38 + py * 4) * 9 + (rng() - 0.5) * 10;
        const shade = Math.max(128, Math.min(252, Math.round(220 + ridgeLift - scarCrevice + fibers)));
        d[idx] = Math.min(255, shade + 4);
        d[idx + 1] = shade;
        d[idx + 2] = Math.max(116, shade - 5);
        d[idx + 3] = 255;
      } else if (y < 462) {
        // Soft transition padding row between palm band and smooth bamboo strip
        d[idx] = 232;
        d[idx + 1] = 232;
        d[idx + 2] = 228;
        d[idx + 3] = 255;
      } else {
        // 3) Smooth near-white bamboo/culm strip with ultra-subtle vertical striations
        const phi = (x / imgW) * Math.PI * 2;
        const stripe = Math.sin(phi * 28) * 4 + (rng() - 0.5) * 4;
        const shade = Math.max(232, Math.min(255, Math.round(247 + stripe)));
        d[idx] = shade;
        d[idx + 1] = Math.min(255, shade + 2);
        d[idx + 2] = Math.max(226, shade - 3);
        d[idx + 3] = 255;
      }
    }
  }
  ctx.putImageData(img, ox, oy);
}

export interface MipLevelData {
  data: Uint8Array;
  width: number;
  height: number;
}

/**
 * Dilates RGB from opaque pixels (alpha >= alphaThreshold) outward into transparent pixels
 * by at least `radiusPx` pixels, isolated per `(cellW x cellH)` tile so adjacent cells never bleed.
 * Transparent pixels keep alpha = 0 so cutout masks stay exact while bilinear filtering and mipmaps
 * never pull black/background fringes into foliage edges.
 */
export function dilateRgbaColorRegion(
  data: Uint8Array,
  atlasW: number,
  yStart: number,
  regionH: number,
  cellW: number,
  cellH: number,
  radiusPx = 8,
  alphaThreshold = 128,
  isNormal = false
): void {
  const cols = Math.max(1, Math.floor(atlasW / cellW));
  const rows = Math.max(1, Math.floor(regionH / cellH));
  const cellPixels = cellW * cellH;
  const distArr = new Int16Array(cellPixels);
  const queueA = new Int32Array(cellPixels);
  const queueB = new Int32Array(cellPixels);

  const offsetsX = [-1, 0, 1, -1, 1, -1, 0, 1];
  const offsetsY = [-1, -1, -1, 0, 0, 1, 1, 1];

  for (let r = 0; r < rows; r++) {
    const oy = yStart + r * cellH;
    for (let c = 0; c < cols; c++) {
      const ox = c * cellW;
      distArr.fill(-1);
      let curLen = 0;

      for (let ly = 0; ly < cellH; ly++) {
        const rowBase = (oy + ly) * atlasW + ox;
        const lRowBase = ly * cellW;
        for (let lx = 0; lx < cellW; lx++) {
          if (data[(rowBase + lx) * 4 + 3] >= alphaThreshold) {
            distArr[lRowBase + lx] = 0;
          }
        }
      }

      for (let ly = 0; ly < cellH; ly++) {
        const lRowBase = ly * cellW;
        for (let lx = 0; lx < cellW; lx++) {
          const li = lRowBase + lx;
          if (distArr[li] === 0) continue;
          let hasOpaqueNeighbor = false;
          for (let k = 0; k < 8; k++) {
            const nx = lx + offsetsX[k];
            const ny = ly + offsetsY[k];
            if (nx >= 0 && nx < cellW && ny >= 0 && ny < cellH && distArr[ny * cellW + nx] === 0) {
              hasOpaqueNeighbor = true;
              break;
            }
          }
          if (hasOpaqueNeighbor) {
            distArr[li] = 1;
            queueA[curLen++] = li;
          }
        }
      }

      let curQ = queueA;
      let nextQ = queueB;
      for (let step = 1; step <= radiusPx && curLen > 0; step++) {
        for (let i = 0; i < curLen; i++) {
          const li = curQ[i];
          const ly = Math.floor(li / cellW);
          const lx = li - ly * cellW;
          let sumR = 0;
          let sumG = 0;
          let sumB = 0;
          let cnt = 0;
          for (let k = 0; k < 8; k++) {
            const nx = lx + offsetsX[k];
            const ny = ly + offsetsY[k];
            if (nx >= 0 && nx < cellW && ny >= 0 && ny < cellH) {
              const nd = distArr[ny * cellW + nx];
              if (nd >= 0 && nd < step) {
                const np = ((oy + ny) * atlasW + (ox + nx)) * 4;
                if (isNormal) {
                  sumR += data[np] - 127.5;
                  sumG += data[np + 1] - 127.5;
                  sumB += data[np + 2] - 127.5;
                } else {
                  sumR += data[np];
                  sumG += data[np + 1];
                  sumB += data[np + 2];
                }
                cnt++;
              }
            }
          }
          if (cnt > 0) {
            const dp = ((oy + ly) * atlasW + (ox + lx)) * 4;
            if (isNormal) {
              const len = Math.hypot(sumR, sumG, sumB);
              if (len > 1e-4) {
                data[dp] = Math.max(0, Math.min(255, Math.round((sumR / len) * 127.5 + 127.5)));
                data[dp + 1] = Math.max(0, Math.min(255, Math.round((sumG / len) * 127.5 + 127.5)));
                data[dp + 2] = Math.max(0, Math.min(255, Math.round((sumB / len) * 127.5 + 127.5)));
              } else {
                data[dp] = 128;
                data[dp + 1] = 255;
                data[dp + 2] = 128;
              }
            } else {
              data[dp] = Math.round(sumR / cnt);
              data[dp + 1] = Math.round(sumG / cnt);
              data[dp + 2] = Math.round(sumB / cnt);
            }
          }
        }

        if (step === radiusPx) break;
        let nextLen = 0;
        for (let i = 0; i < curLen; i++) {
          const li = curQ[i];
          const ly = Math.floor(li / cellW);
          const lx = li - ly * cellW;
          for (let k = 0; k < 8; k++) {
            const nx = lx + offsetsX[k];
            const ny = ly + offsetsY[k];
            if (nx >= 0 && nx < cellW && ny >= 0 && ny < cellH) {
              const ni = ny * cellW + nx;
              if (distArr[ni] === -1) {
                distArr[ni] = step + 1;
                nextQ[nextLen++] = ni;
              }
            }
          }
        }
        const tmp = curQ;
        curQ = nextQ;
        nextQ = tmp;
        curLen = nextLen;
      }
    }
  }
}

/** Computes fraction of pixels with alpha >= alphaThreshold in a rectangular region. */
export function computeRegionAlphaCoverage(
  data: Uint8Array,
  width: number,
  x0: number,
  y0: number,
  regionW: number,
  regionH: number,
  alphaThreshold = 128
): number {
  let pass = 0;
  const total = Math.max(1, regionW * regionH);
  for (let ly = 0; ly < regionH; ly++) {
    const rowBase = (y0 + ly) * width + x0;
    for (let lx = 0; lx < regionW; lx++) {
      if (data[(rowBase + lx) * 4 + 3] >= alphaThreshold) pass++;
    }
  }
  return pass / total;
}

/** Scales alpha inside a sub-region so the fraction of pixels >= alphaThreshold matches `targetCoverage`. */
function preserveRegionAlphaCoverage(
  data: Uint8Array,
  width: number,
  x0: number,
  y0: number,
  regionW: number,
  regionH: number,
  targetCoverage: number,
  alphaThreshold = 128
): void {
  if (targetCoverage <= 0.001 || targetCoverage >= 0.999) return;
  const total = regionW * regionH;
  if (total < 4) return;
  const targetCount = targetCoverage * total;

  let lo = 0.25;
  let hi = 4.0;
  for (let iter = 0; iter < 14; iter++) {
    const mid = (lo + hi) * 0.5;
    let count = 0;
    const minAlpha = alphaThreshold / mid;
    for (let ly = 0; ly < regionH; ly++) {
      const rowBase = (y0 + ly) * width + x0;
      for (let lx = 0; lx < regionW; lx++) {
        if (data[(rowBase + lx) * 4 + 3] >= minAlpha) count++;
      }
    }
    if (count < targetCount) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const scale = (lo + hi) * 0.5;
  for (let ly = 0; ly < regionH; ly++) {
    const rowBase = (y0 + ly) * width + x0;
    for (let lx = 0; lx < regionW; lx++) {
      const p = (rowBase + lx) * 4 + 3;
      const v = Math.round(data[p] * scale);
      data[p] = v > 255 ? 255 : v;
    }
  }
}

export interface CoverageMipmapOptions {
  colorH: number;
  colorCols: number;
  colorRows: number;
  normalH?: number;
  alphaThreshold?: number;
}

/**
 * Generates a full mipmap chain for an RGBA texture where:
 * - Color region `[0, colorH)` and optional normal region `[colorH, height)` are downsampled independently.
 * - Color alpha is scaled per cell (when cell >= 4px) or per region so the fraction of pixels
 *   with alpha >= alphaThreshold stays equal to mip 0 at every mip level.
 * - Normal vectors are box-averaged over valid pixels and renormalized back to unit length.
 */
export function buildCoveragePreservedMipmaps(
  mip0: Uint8Array,
  baseW: number,
  baseH: number,
  options: CoverageMipmapOptions
): MipLevelData[] {
  const alphaThreshold = options.alphaThreshold ?? 128;
  const colorH0 = options.colorH;
  const hasNormal = (options.normalH ?? 0) > 0 && colorH0 < baseH;
  const colorCols = Math.max(1, options.colorCols);
  const colorRows = Math.max(1, options.colorRows);
  const baseCellW = Math.max(1, Math.floor(baseW / colorCols));
  const baseCellH = Math.max(1, Math.floor(colorH0 / colorRows));

  const cellCoverages = new Float32Array(colorCols * colorRows);
  for (let r = 0; r < colorRows; r++) {
    for (let c = 0; c < colorCols; c++) {
      cellCoverages[r * colorCols + c] = computeRegionAlphaCoverage(
        mip0,
        baseW,
        c * baseCellW,
        r * baseCellH,
        baseCellW,
        baseCellH,
        alphaThreshold
      );
    }
  }
  const globalCoverage = computeRegionAlphaCoverage(mip0, baseW, 0, 0, baseW, colorH0, alphaThreshold);

  const levels: MipLevelData[] = [{ data: new Uint8Array(mip0), width: baseW, height: baseH }];
  let prevW = baseW;
  let prevH = baseH;
  let prevColorH = colorH0;
  let prevData = levels[0].data;

  while (prevW > 1 || prevH > 1) {
    const nextW = Math.max(1, prevW >> 1);
    const nextH = Math.max(1, prevH >> 1);
    const nextColorH = hasNormal ? Math.max(1, Math.min(nextH - 1, prevColorH >> 1)) : nextH;
    const nextNormalH = hasNormal ? nextH - nextColorH : 0;
    const nextData = new Uint8Array(nextW * nextH * 4);

    for (let y = 0; y < nextColorH; y++) {
      const sy0 = Math.min(prevColorH - 1, y * 2);
      const sy1 = Math.min(prevColorH - 1, y * 2 + 1);
      for (let x = 0; x < nextW; x++) {
        const sx0 = Math.min(prevW - 1, x * 2);
        const sx1 = Math.min(prevW - 1, x * 2 + 1);
        const s0 = (sy0 * prevW + sx0) * 4;
        const s1 = (sy0 * prevW + sx1) * 4;
        const s2 = (sy1 * prevW + sx0) * 4;
        const s3 = (sy1 * prevW + sx1) * 4;

        let sumR = 0;
        let sumG = 0;
        let sumB = 0;
        let sumA = 0;
        let rawR = 0;
        let rawG = 0;
        let rawB = 0;
        for (let k = 0; k < 4; k++) {
          const sp = k === 0 ? s0 : k === 1 ? s1 : k === 2 ? s2 : s3;
          const a = prevData[sp + 3];
          rawR += prevData[sp];
          rawG += prevData[sp + 1];
          rawB += prevData[sp + 2];
          if (a > 0) {
            sumR += prevData[sp] * a;
            sumG += prevData[sp + 1] * a;
            sumB += prevData[sp + 2] * a;
            sumA += a;
          }
        }
        const dp = (y * nextW + x) * 4;
        if (sumA > 0) {
          nextData[dp] = Math.round(sumR / sumA);
          nextData[dp + 1] = Math.round(sumG / sumA);
          nextData[dp + 2] = Math.round(sumB / sumA);
        } else {
          nextData[dp] = Math.round(rawR * 0.25);
          nextData[dp + 1] = Math.round(rawG * 0.25);
          nextData[dp + 2] = Math.round(rawB * 0.25);
        }
        nextData[dp + 3] = Math.round((prevData[s0 + 3] + prevData[s1 + 3] + prevData[s2 + 3] + prevData[s3 + 3]) * 0.25);
      }
    }

    const mipCellW = Math.floor(nextW / colorCols);
    const mipCellH = Math.floor(nextColorH / colorRows);
    if (mipCellW >= 4 && mipCellH >= 4 && mipCellW * colorCols === nextW && mipCellH * colorRows === nextColorH) {
      for (let r = 0; r < colorRows; r++) {
        for (let c = 0; c < colorCols; c++) {
          preserveRegionAlphaCoverage(
            nextData,
            nextW,
            c * mipCellW,
            r * mipCellH,
            mipCellW,
            mipCellH,
            cellCoverages[r * colorCols + c],
            alphaThreshold
          );
        }
      }
    } else if (nextW >= 4 && nextColorH >= 4) {
      preserveRegionAlphaCoverage(nextData, nextW, 0, 0, nextW, nextColorH, globalCoverage, alphaThreshold);
    }

    if (hasNormal && nextNormalH > 0) {
      const prevNormalH = prevH - prevColorH;
      for (let ny = 0; ny < nextNormalH; ny++) {
        const sy0 = prevColorH + Math.min(prevNormalH - 1, ny * 2);
        const sy1 = prevColorH + Math.min(prevNormalH - 1, ny * 2 + 1);
        for (let x = 0; x < nextW; x++) {
          const sx0 = Math.min(prevW - 1, x * 2);
          const sx1 = Math.min(prevW - 1, x * 2 + 1);
          const s0 = (sy0 * prevW + sx0) * 4;
          const s1 = (sy0 * prevW + sx1) * 4;
          const s2 = (sy1 * prevW + sx0) * 4;
          const s3 = (sy1 * prevW + sx1) * 4;
          let sumNx = 0;
          let sumNy = 0;
          let sumNz = 0;
          let validCnt = 0;
          let allNx = 0;
          let allNy = 0;
          let allNz = 0;
          for (let k = 0; k < 4; k++) {
            const sp = k === 0 ? s0 : k === 1 ? s1 : k === 2 ? s2 : s3;
            const vx = prevData[sp] - 127.5;
            const vy = prevData[sp + 1] - 127.5;
            const vz = prevData[sp + 2] - 127.5;
            allNx += vx;
            allNy += vy;
            allNz += vz;
            if (prevData[sp + 3] >= alphaThreshold) {
              sumNx += vx;
              sumNy += vy;
              sumNz += vz;
              validCnt++;
            }
          }
          const dp = ((nextColorH + ny) * nextW + x) * 4;
          const bx = validCnt > 0 ? sumNx : allNx;
          const by = validCnt > 0 ? sumNy : allNy;
          const bz = validCnt > 0 ? sumNz : allNz;
          const len = Math.hypot(bx, by, bz);
          if (len > 1e-4) {
            nextData[dp] = Math.max(0, Math.min(255, Math.round((bx / len) * 127.5 + 127.5)));
            nextData[dp + 1] = Math.max(0, Math.min(255, Math.round((by / len) * 127.5 + 127.5)));
            nextData[dp + 2] = Math.max(0, Math.min(255, Math.round((bz / len) * 127.5 + 127.5)));
          } else {
            nextData[dp] = 128;
            nextData[dp + 1] = 255;
            nextData[dp + 2] = 128;
          }
          nextData[dp + 3] = validCnt > 0 ? 255 : 0;
        }
      }
    }

    levels.push({ data: nextData, width: nextW, height: nextH });
    prevW = nextW;
    prevH = nextH;
    prevColorH = nextColorH;
    prevData = nextData;
  }

  return levels;
}

export function yieldTreeTaskFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve();
        }
      }, 32);
      requestAnimationFrame(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve();
        }
      });
    } else {
      setTimeout(resolve, 0);
    }
  });
}

function nowTreeMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function dilateRgbaSingleCell(
  data: Uint8Array,
  atlasW: number,
  ox: number,
  oy: number,
  cellW: number,
  cellH: number,
  radiusPx: number,
  alphaThreshold: number,
  isNormal: boolean,
  distArr: Int16Array,
  queueA: Int32Array,
  queueB: Int32Array
): void {
  const offsetsX = [-1, 0, 1, -1, 1, -1, 0, 1];
  const offsetsY = [-1, -1, -1, 0, 0, 1, 1, 1];
  distArr.fill(-1);
  let curLen = 0;

  for (let ly = 0; ly < cellH; ly++) {
    const rowBase = (oy + ly) * atlasW + ox;
    const lRowBase = ly * cellW;
    for (let lx = 0; lx < cellW; lx++) {
      if (data[(rowBase + lx) * 4 + 3] >= alphaThreshold) {
        distArr[lRowBase + lx] = 0;
      }
    }
  }

  for (let ly = 0; ly < cellH; ly++) {
    const lRowBase = ly * cellW;
    for (let lx = 0; lx < cellW; lx++) {
      const li = lRowBase + lx;
      if (distArr[li] === 0) continue;
      let hasOpaqueNeighbor = false;
      for (let k = 0; k < 8; k++) {
        const nx = lx + offsetsX[k];
        const ny = ly + offsetsY[k];
        if (nx >= 0 && nx < cellW && ny >= 0 && ny < cellH && distArr[ny * cellW + nx] === 0) {
          hasOpaqueNeighbor = true;
          break;
        }
      }
      if (hasOpaqueNeighbor) {
        distArr[li] = 1;
        queueA[curLen++] = li;
      }
    }
  }

  let curQ = queueA;
  let nextQ = queueB;
  for (let step = 1; step <= radiusPx && curLen > 0; step++) {
    for (let i = 0; i < curLen; i++) {
      const li = curQ[i];
      const ly = Math.floor(li / cellW);
      const lx = li - ly * cellW;
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let cnt = 0;
      for (let k = 0; k < 8; k++) {
        const nx = lx + offsetsX[k];
        const ny = ly + offsetsY[k];
        if (nx >= 0 && nx < cellW && ny >= 0 && ny < cellH) {
          const nd = distArr[ny * cellW + nx];
          if (nd >= 0 && nd < step) {
            const np = ((oy + ny) * atlasW + (ox + nx)) * 4;
            if (isNormal) {
              sumR += data[np] - 127.5;
              sumG += data[np + 1] - 127.5;
              sumB += data[np + 2] - 127.5;
            } else {
              sumR += data[np];
              sumG += data[np + 1];
              sumB += data[np + 2];
            }
            cnt++;
          }
        }
      }
      if (cnt > 0) {
        const dp = ((oy + ly) * atlasW + (ox + lx)) * 4;
        if (isNormal) {
          const len = Math.hypot(sumR, sumG, sumB);
          if (len > 1e-4) {
            data[dp] = Math.max(0, Math.min(255, Math.round((sumR / len) * 127.5 + 127.5)));
            data[dp + 1] = Math.max(0, Math.min(255, Math.round((sumG / len) * 127.5 + 127.5)));
            data[dp + 2] = Math.max(0, Math.min(255, Math.round((sumB / len) * 127.5 + 127.5)));
          } else {
            data[dp] = 128;
            data[dp + 1] = 255;
            data[dp + 2] = 128;
          }
        } else {
          data[dp] = Math.round(sumR / cnt);
          data[dp + 1] = Math.round(sumG / cnt);
          data[dp + 2] = Math.round(sumB / cnt);
        }
      }
    }

    if (step === radiusPx) break;
    let nextLen = 0;
    for (let i = 0; i < curLen; i++) {
      const li = curQ[i];
      const ly = Math.floor(li / cellW);
      const lx = li - ly * cellW;
      for (let k = 0; k < 8; k++) {
        const nx = lx + offsetsX[k];
        const ny = ly + offsetsY[k];
        if (nx >= 0 && nx < cellW && ny >= 0 && ny < cellH) {
          const ni = ny * cellW + nx;
          if (distArr[ni] === -1) {
            distArr[ni] = step + 1;
            nextQ[nextLen++] = ni;
          }
        }
      }
    }
    const tmp = curQ;
    curQ = nextQ;
    nextQ = tmp;
    curLen = nextLen;
  }
}

/**
 * Chunked async variant of `dilateRgbaColorRegion` that yields cell-by-cell whenever a slice
 * exceeds `sliceBudgetMs` (default 12 ms) so the main thread stays well under 50 ms.
 */
export async function dilateRgbaColorRegionAsync(
  data: Uint8Array,
  atlasW: number,
  yStart: number,
  regionH: number,
  cellW: number,
  cellH: number,
  radiusPx = 8,
  alphaThreshold = 128,
  isNormal = false,
  yieldFn: () => Promise<void> = yieldTreeTaskFrame,
  sliceBudgetMs = 6
): Promise<void> {
  const cols = Math.max(1, Math.floor(atlasW / cellW));
  const rows = Math.max(1, Math.floor(regionH / cellH));
  const cellPixels = cellW * cellH;
  const distArr = new Int16Array(cellPixels);
  const queueA = new Int32Array(cellPixels);
  const queueB = new Int32Array(cellPixels);
  let sliceStart = nowTreeMs();
  for (let r = 0; r < rows; r++) {
    const oy = yStart + r * cellH;
    for (let c = 0; c < cols; c++) {
      const ox = c * cellW;
      dilateRgbaSingleCell(
        data,
        atlasW,
        ox,
        oy,
        cellW,
        cellH,
        radiusPx,
        alphaThreshold,
        isNormal,
        distArr,
        queueA,
        queueB
      );
      if ((r + 1 < rows || c + 1 < cols) && nowTreeMs() - sliceStart >= sliceBudgetMs) {
        await yieldFn();
        sliceStart = nowTreeMs();
      }
    }
  }
}

/**
 * Chunked async variant of `buildCoveragePreservedMipmaps` that yields between rows and cells
 * so generating mipmaps for large atlases never stalls a frame past 50 ms.
 */
export async function buildCoveragePreservedMipmapsAsync(
  mip0: Uint8Array,
  baseW: number,
  baseH: number,
  options: CoverageMipmapOptions,
  yieldFn: () => Promise<void> = yieldTreeTaskFrame,
  sliceBudgetMs = 6
): Promise<MipLevelData[]> {
  const alphaThreshold = options.alphaThreshold ?? 128;
  const colorH0 = options.colorH;
  const hasNormal = (options.normalH ?? 0) > 0 && colorH0 < baseH;
  const colorCols = Math.max(1, options.colorCols);
  const colorRows = Math.max(1, options.colorRows);
  const baseCellW = Math.max(1, Math.floor(baseW / colorCols));
  const baseCellH = Math.max(1, Math.floor(colorH0 / colorRows));

  let sliceStart = nowTreeMs();
  const cellCoverages = new Float32Array(colorCols * colorRows);
  for (let r = 0; r < colorRows; r++) {
    for (let c = 0; c < colorCols; c++) {
      cellCoverages[r * colorCols + c] = computeRegionAlphaCoverage(
        mip0,
        baseW,
        c * baseCellW,
        r * baseCellH,
        baseCellW,
        baseCellH,
        alphaThreshold
      );
    }
    if (nowTreeMs() - sliceStart >= sliceBudgetMs) {
      await yieldFn();
      sliceStart = nowTreeMs();
    }
  }
  const globalCoverage = computeRegionAlphaCoverage(mip0, baseW, 0, 0, baseW, colorH0, alphaThreshold);

  const levels: MipLevelData[] = [{ data: new Uint8Array(mip0), width: baseW, height: baseH }];
  let prevW = baseW;
  let prevH = baseH;
  let prevColorH = colorH0;
  let prevData = levels[0].data;
  if (nowTreeMs() - sliceStart >= sliceBudgetMs) {
    await yieldFn();
    sliceStart = nowTreeMs();
  }

  while (prevW > 1 || prevH > 1) {
    if (nowTreeMs() - sliceStart >= sliceBudgetMs) {
      await yieldFn();
      sliceStart = nowTreeMs();
    }
    const nextW = Math.max(1, prevW >> 1);
    const nextH = Math.max(1, prevH >> 1);
    const nextColorH = hasNormal ? Math.max(1, Math.min(nextH - 1, prevColorH >> 1)) : nextH;
    const nextNormalH = hasNormal ? nextH - nextColorH : 0;
    const nextData = new Uint8Array(nextW * nextH * 4);

    for (let y = 0; y < nextColorH; y++) {
      const sy0 = Math.min(prevColorH - 1, y * 2);
      const sy1 = Math.min(prevColorH - 1, y * 2 + 1);
      for (let x = 0; x < nextW; x++) {
        const sx0 = Math.min(prevW - 1, x * 2);
        const sx1 = Math.min(prevW - 1, x * 2 + 1);
        const s0 = (sy0 * prevW + sx0) * 4;
        const s1 = (sy0 * prevW + sx1) * 4;
        const s2 = (sy1 * prevW + sx0) * 4;
        const s3 = (sy1 * prevW + sx1) * 4;

        let sumR = 0;
        let sumG = 0;
        let sumB = 0;
        let sumA = 0;
        let rawR = 0;
        let rawG = 0;
        let rawB = 0;
        for (let k = 0; k < 4; k++) {
          const sp = k === 0 ? s0 : k === 1 ? s1 : k === 2 ? s2 : s3;
          const a = prevData[sp + 3];
          rawR += prevData[sp];
          rawG += prevData[sp + 1];
          rawB += prevData[sp + 2];
          if (a > 0) {
            sumR += prevData[sp] * a;
            sumG += prevData[sp + 1] * a;
            sumB += prevData[sp + 2] * a;
            sumA += a;
          }
        }
        const dp = (y * nextW + x) * 4;
        if (sumA > 0) {
          nextData[dp] = Math.round(sumR / sumA);
          nextData[dp + 1] = Math.round(sumG / sumA);
          nextData[dp + 2] = Math.round(sumB / sumA);
        } else {
          nextData[dp] = Math.round(rawR * 0.25);
          nextData[dp + 1] = Math.round(rawG * 0.25);
          nextData[dp + 2] = Math.round(rawB * 0.25);
        }
        nextData[dp + 3] = Math.round((prevData[s0 + 3] + prevData[s1 + 3] + prevData[s2 + 3] + prevData[s3 + 3]) * 0.25);
      }
      if ((y & 31) === 31 && nowTreeMs() - sliceStart >= sliceBudgetMs) {
        await yieldFn();
        sliceStart = nowTreeMs();
      }
    }

    const mipCellW = Math.floor(nextW / colorCols);
    const mipCellH = Math.floor(nextColorH / colorRows);
    if (mipCellW >= 4 && mipCellH >= 4 && mipCellW * colorCols === nextW && mipCellH * colorRows === nextColorH) {
      for (let r = 0; r < colorRows; r++) {
        for (let c = 0; c < colorCols; c++) {
          preserveRegionAlphaCoverage(
            nextData,
            nextW,
            c * mipCellW,
            r * mipCellH,
            mipCellW,
            mipCellH,
            cellCoverages[r * colorCols + c],
            alphaThreshold
          );
        }
        if (nowTreeMs() - sliceStart >= sliceBudgetMs) {
          await yieldFn();
          sliceStart = nowTreeMs();
        }
      }
    } else if (nextW >= 4 && nextColorH >= 4) {
      preserveRegionAlphaCoverage(nextData, nextW, 0, 0, nextW, nextColorH, globalCoverage, alphaThreshold);
    }

    if (hasNormal && nextNormalH > 0) {
      const prevNormalH = prevH - prevColorH;
      for (let ny = 0; ny < nextNormalH; ny++) {
        const sy0 = prevColorH + Math.min(prevNormalH - 1, ny * 2);
        const sy1 = prevColorH + Math.min(prevNormalH - 1, ny * 2 + 1);
        for (let x = 0; x < nextW; x++) {
          const sx0 = Math.min(prevW - 1, x * 2);
          const sx1 = Math.min(prevW - 1, x * 2 + 1);
          const s0 = (sy0 * prevW + sx0) * 4;
          const s1 = (sy0 * prevW + sx1) * 4;
          const s2 = (sy1 * prevW + sx0) * 4;
          const s3 = (sy1 * prevW + sx1) * 4;
          let sumNx = 0;
          let sumNy = 0;
          let sumNz = 0;
          let validCnt = 0;
          let allNx = 0;
          let allNy = 0;
          let allNz = 0;
          for (let k = 0; k < 4; k++) {
            const sp = k === 0 ? s0 : k === 1 ? s1 : k === 2 ? s2 : s3;
            const vx = prevData[sp] - 127.5;
            const vy = prevData[sp + 1] - 127.5;
            const vz = prevData[sp + 2] - 127.5;
            allNx += vx;
            allNy += vy;
            allNz += vz;
            if (prevData[sp + 3] >= alphaThreshold) {
              sumNx += vx;
              sumNy += vy;
              sumNz += vz;
              validCnt++;
            }
          }
          const dp = ((nextColorH + ny) * nextW + x) * 4;
          const bx = validCnt > 0 ? sumNx : allNx;
          const by = validCnt > 0 ? sumNy : allNy;
          const bz = validCnt > 0 ? sumNz : allNz;
          const len = Math.hypot(bx, by, bz);
          if (len > 1e-4) {
            nextData[dp] = Math.max(0, Math.min(255, Math.round((bx / len) * 127.5 + 127.5)));
            nextData[dp + 1] = Math.max(0, Math.min(255, Math.round((by / len) * 127.5 + 127.5)));
            nextData[dp + 2] = Math.max(0, Math.min(255, Math.round((bz / len) * 127.5 + 127.5)));
          } else {
            nextData[dp] = 128;
            nextData[dp + 1] = 255;
            nextData[dp + 2] = 128;
          }
          nextData[dp + 3] = validCnt > 0 ? 255 : 0;
        }
        if ((ny & 31) === 31 && nowTreeMs() - sliceStart >= sliceBudgetMs) {
          await yieldFn();
          sliceStart = nowTreeMs();
        }
      }
    }

    levels.push({ data: nextData, width: nextW, height: nextH });
    prevW = nextW;
    prevH = nextH;
    prevColorH = nextColorH;
    prevData = nextData;
  }

  return levels;
}

type AnyCanvas2DContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function paintAllFoliageSlots(ctx: AnyCanvas2DContext): void {
  ctx.clearRect(0, 0, FOLIAGE_ATLAS_SIZE, FOLIAGE_ATLAS_SIZE);
  const painters: ReadonlyArray<(c: CanvasRenderingContext2D, ox: number, oy: number, w: number, h: number) => void> = [
    paintSlot0BroadLeaves,
    paintSlot1CompoundLeaves,
    paintSlot2NarrowLeaves,
    paintSlot3PalmFrond,
    paintSlot4YellowFlowers,
    paintSlot5PinkFlowers,
    paintSlot6FineTuft,
    paintSlot7SolidWhite,
  ];
  for (let slot = 0; slot < painters.length; slot++) {
    const col = slot % FOLIAGE_ATLAS_COLS;
    const row = Math.floor(slot / FOLIAGE_ATLAS_COLS);
    const ox = col * FOLIAGE_CELL_W;
    const oy = row * FOLIAGE_CELL_H;
    ctx.save();
    ctx.beginPath();
    ctx.rect(ox + 2, oy + 2, FOLIAGE_CELL_W - 4, FOLIAGE_CELL_H - 4);
    ctx.clip();
    painters[slot](ctx as CanvasRenderingContext2D, ox, oy, FOLIAGE_CELL_W, FOLIAGE_CELL_H);
    ctx.restore();
  }
}

function flipRgbaRowsVertical(src: Uint8ClampedArray | Uint8Array): Uint8Array {
  const flipped = new Uint8Array(src.length);
  const rowBytes = FOLIAGE_ATLAS_SIZE * 4;
  for (let y = 0; y < FOLIAGE_ATLAS_SIZE; y++) {
    const dstY = FOLIAGE_ATLAS_SIZE - 1 - y;
    flipped.set(src.subarray(y * rowBytes, (y + 1) * rowBytes), dstY * rowBytes);
  }
  return flipped;
}

/** Paints, dilates, and builds coverage-preserved mipmaps using OffscreenCanvas (safe inside Web Workers). */
export function buildFoliageAtlasMipmapsSync(ctx: AnyCanvas2DContext): MipLevelData[] {
  paintAllFoliageSlots(ctx);
  const img = ctx.getImageData(0, 0, FOLIAGE_ATLAS_SIZE, FOLIAGE_ATLAS_SIZE);
  const flipped = flipRgbaRowsVertical(img.data);
  dilateRgbaColorRegion(
    flipped,
    FOLIAGE_ATLAS_SIZE,
    0,
    FOLIAGE_ATLAS_SIZE,
    FOLIAGE_CELL_W,
    FOLIAGE_CELL_H,
    8,
    128,
    false
  );
  return buildCoveragePreservedMipmaps(flipped, FOLIAGE_ATLAS_SIZE, FOLIAGE_ATLAS_SIZE, {
    colorH: FOLIAGE_ATLAS_SIZE,
    colorCols: FOLIAGE_ATLAS_COLS,
    colorRows: FOLIAGE_ATLAS_ROWS,
    alphaThreshold: 128,
  });
}

/** Async main-thread foliage atlas mipmap builder that yields between dilation and mip levels. */
export async function createFoliageAtlasMipmapsAsync(
  yieldFn: () => Promise<void> = yieldTreeTaskFrame
): Promise<MipLevelData[]> {
  if (typeof document === 'undefined' && typeof OffscreenCanvas !== 'function') {
    return [{ data: new Uint8Array([255, 255, 255, 255]), width: 1, height: 1 }];
  }
  let ctx: AnyCanvas2DContext | null = null;
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = FOLIAGE_ATLAS_SIZE;
    canvas.height = FOLIAGE_ATLAS_SIZE;
    ctx = canvas.getContext('2d');
  } else {
    const canvas = new OffscreenCanvas(FOLIAGE_ATLAS_SIZE, FOLIAGE_ATLAS_SIZE);
    ctx = canvas.getContext('2d');
  }
  if (!ctx) {
    return [{ data: new Uint8Array([255, 255, 255, 255]), width: 1, height: 1 }];
  }

  paintAllFoliageSlots(ctx);
  await yieldFn();
  const img = ctx.getImageData(0, 0, FOLIAGE_ATLAS_SIZE, FOLIAGE_ATLAS_SIZE);
  const flipped = flipRgbaRowsVertical(img.data);
  await yieldFn();

  await dilateRgbaColorRegionAsync(
    flipped,
    FOLIAGE_ATLAS_SIZE,
    0,
    FOLIAGE_ATLAS_SIZE,
    FOLIAGE_CELL_W,
    FOLIAGE_CELL_H,
    8,
    128,
    false,
    yieldFn
  );
  return buildCoveragePreservedMipmapsAsync(
    flipped,
    FOLIAGE_ATLAS_SIZE,
    FOLIAGE_ATLAS_SIZE,
    {
      colorH: FOLIAGE_ATLAS_SIZE,
      colorCols: FOLIAGE_ATLAS_COLS,
      colorRows: FOLIAGE_ATLAS_ROWS,
      alphaThreshold: 128,
    },
    yieldFn
  );
}

/** Constructs a ready GPU DataTexture from precomputed foliage mipmap levels. */
export function buildFoliageAtlasFromMipmaps(
  mipmaps: ReadonlyArray<MipLevelData>,
  maxAnisotropy = 4
): THREE.Texture {
  const m0 = mipmaps[0];
  const texture = new THREE.DataTexture(m0.data, m0.width, m0.height, THREE.RGBAFormat);
  if (mipmaps.length > 1) {
    texture.mipmaps = mipmaps as unknown as THREE.DataTexture['mipmaps'];
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
  } else {
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
  }
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.flipY = false;
  texture.unpackAlignment = 1;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.anisotropy = Math.max(1, Math.min(8, maxAnisotropy));
  texture.needsUpdate = true;
  return texture;
}

/**
 * Generates the single shared 1024x1024 foliage & flower atlas with dilated RGB edges and
 * coverage-preserved mipmaps so canopies never thin out with distance.
 */
export function createFoliageAtlasTexture(maxAnisotropy = 4): THREE.Texture {
  if (typeof document === 'undefined') {
    const data = new Uint8Array([255, 255, 255, 255]);
    const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  const canvas = document.createElement('canvas');
  canvas.width = FOLIAGE_ATLAS_SIZE;
  canvas.height = FOLIAGE_ATLAS_SIZE;
  const ctx = canvas.getContext('2d')!;
  const mipmaps = buildFoliageAtlasMipmapsSync(ctx);
  return buildFoliageAtlasFromMipmaps(mipmaps, maxAnisotropy);
}
