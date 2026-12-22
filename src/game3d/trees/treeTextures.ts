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
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(ox, oy, w, h);
}

/**
 * Generates the single shared 1024x1024 foliage & flower atlas CanvasTexture with mipmaps.
 * Slots 0..3: 4 leaf cluster types (broad, compound, narrow, palm frond)
 * Slots 4..5: 2 flowering cluster types (yellow & pink guayacán)
 * Slot 6: fine shrub/guadua leaf tuft
 * Slot 7: solid opaque white cell so wood/bark shares the exact same draw call safely with alphaTest 0.5.
 */
export function createFoliageAtlasTexture(maxAnisotropy = 4): THREE.Texture {
  if (typeof document === 'undefined') {
    // Headless Node fallback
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
    painters[slot](ctx, ox, oy, FOLIAGE_CELL_W, FOLIAGE_CELL_H);
    ctx.restore();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.anisotropy = Math.max(1, Math.min(8, maxAnisotropy));
  texture.needsUpdate = true;
  return texture;
}
