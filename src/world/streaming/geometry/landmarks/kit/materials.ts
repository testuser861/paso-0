import type { ArchLayerBuffer } from '../../../../../game3d/buildingArchitecture';
import {
  emitBox,
  emitFrontPanel,
  type LandmarkLocalFrame,
  type RGB,
} from './core';

/**
 * Wall material & surface-texture presets matching the real shader encodings in
 * `src/game3d/worldShaderEnhancer.ts` (`aMatParams.x = styleNorm`, where `styleId = styleNorm * 4.0`).
 *
 * NOTE: Catalog & reusable detail emitters only. Do not auto-apply across existing
 * tiles until an explicit user prompt or future map-fill algorithm schedules them.
 */

export type WallMaterialStyleKey =
  | 'stucco'
  | 'brick'
  | 'modern_panel'
  | 'corrugated_metal'
  | 'ashlar_stone';

export interface WallMaterialPreset {
  id: WallMaterialStyleKey;
  displayName: string;
  /** Encoded value passed into `ArchLayerBuffer.matParams` (`x` channel). */
  styleNorm: number;
  /** Decoded shader branch value (`styleNorm * 4.0`). */
  styleId: number;
  /** Typical architectural contexts in Valle de Aburrá. */
  typicalUses: readonly string[];
  /** Suggested sRGB-ish vertex base color examples (0..1) multiplied by `facadeMap`. */
  samplePalettes: ReadonlyArray<{ name: string; rgb: RGB }>;
  /** Shader micro-relief and weathering notes. */
  shaderNotes: string;
}

export const WALL_MATERIAL_PRESETS: Readonly<Record<WallMaterialStyleKey, WallMaterialPreset>> = {
  stucco: {
    id: 'stucco',
    displayName: 'Estuco / Concreto Liso Colonial',
    styleNorm: 0.0,
    styleId: 0,
    typicalUses: [
      'Iglesias neoclásicas y fachadas coloniales revocadas',
      'Casas tradicionales pintadas en tonos crema, ocre o blanco',
      'Muros interiores de patios y zócalos lisos',
    ],
    samplePalettes: [
      { name: 'Crema colonial', rgb: [0.95, 0.92, 0.84] },
      { name: 'Ocre moldura', rgb: [0.89, 0.80, 0.56] },
      { name: 'Blanco cal', rgb: [0.94, 0.92, 0.88] },
    ],
    shaderNotes: 'Micro-relieve suave de estuco en dos octavas + pátina vertical de lluvia a < 85 m.',
  },
  brick: {
    id: 'brick',
    displayName: 'Ladrillo a la Vista / Aparejo',
    styleNorm: 0.25,
    styleId: 1,
    typicalUses: [
      'Edificios residenciales y comerciales de Medellín (arquitectura paisa moderna)',
      'Basílica Metropolitana y equipamientos cívicos',
      'Muros medianeros o locales tipo galería/panadería',
    ],
    samplePalettes: [
      { name: 'Ladrillo terracota', rgb: [0.68, 0.34, 0.25] },
      { name: 'Ladrillo oscuro', rgb: [0.54, 0.26, 0.19] },
      { name: 'Ladrillo ocre', rgb: [0.76, 0.50, 0.32] },
    ],
    shaderNotes: 'Aparejo trabado (3.4 × 8.5 hiladas/m) con mortero y variación de tono por pieza.',
  },
  modern_panel: {
    id: 'modern_panel',
    displayName: 'Panel Modular / Concreto Arquitectónico',
    styleNorm: 0.5,
    styleId: 2,
    typicalUses: [
      'Torres corporativas, oficinas y centros comerciales contemporáneos',
      'Basamentos en concreto a la vista o aluminio compuesto',
      'Estaciones y puentes peatonales modernos',
    ],
    samplePalettes: [
      { name: 'Concreto claro', rgb: [0.76, 0.77, 0.78] },
      { name: 'Gris grafito', rgb: [0.36, 0.38, 0.42] },
    ],
    shaderNotes: 'Juntas modulares (0.38 × 0.62) y respuesta especular más lisa (0.72) en lluvia.',
  },
  corrugated_metal: {
    id: 'corrugated_metal',
    displayName: 'Lámina Corrugada / Industrial',
    styleNorm: 0.75,
    styleId: 3,
    typicalUses: [
      'Bodegas, talleres automotrices y cerramientos metálicos',
      'Rejas enrollables o cubiertas laterales de parqueaderos',
    ],
    samplePalettes: [
      { name: 'Zinc gris', rgb: [0.58, 0.60, 0.63] },
      { name: 'Azul industrial', rgb: [0.22, 0.36, 0.52] },
    ],
    shaderNotes: 'Acanalado sinusoidal vertical (`sin(x * 11.0)`) con brillo metálico moderado (0.55).',
  },
  ashlar_stone: {
    id: 'ashlar_stone',
    displayName: 'Sillar de Piedra / Cantería Ashlar',
    styleNorm: 1.0,
    styleId: 4,
    typicalUses: [
      'Zócalos y basamentos de iglesias y edificios patrimoniales',
      'Muros de contención de rampas, escalinatas y parques',
      'Pilares monumentales y muros de mampostería en bloque gris',
    ],
    samplePalettes: [
      { name: 'Bloque gris concreto', rgb: [0.46, 0.45, 0.42] },
      { name: 'Piedra arenisca', rgb: [0.66, 0.63, 0.57] },
      { name: 'Mármol vinotinto', rgb: [0.47, 0.20, 0.19] },
    ],
    shaderNotes: 'Bloques trabados (1.35 × 2.4) con junta sutil de sombra para escala monumental.',
  },
};

export const WALL_MATERIAL_LIST: ReadonlyArray<WallMaterialPreset> = Object.values(WALL_MATERIAL_PRESETS);

/** Emits a vertical rainwater downspout pipe attached to a facade wall face (`+w`). */
export function emitWallDownspout(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u: number,
  y0: number,
  y1: number,
  wFace: number,
  pipeCol: RGB,
  bracketCol: RGB = pipeCol,
  baseY = f.floorY
): void {
  const half = 0.045;
  const wPipe = wFace + 0.06;
  emitBox(buf, f, u - half, u + half, y0, y1, wFace, wPipe + half, pipeCol, { baseY });
  // Collector shoe curving slightly outward at sidewalk base
  emitBox(buf, f, u - half * 1.1, u + half * 1.1, y0, y0 + 0.18, wFace, wPipe + 0.12, pipeCol, { baseY });
  // Mounting clamp brackets spaced roughly every 2.2 m
  const span = Math.max(0.5, y1 - y0);
  const steps = Math.max(2, Math.floor(span / 2.2));
  for (let i = 1; i <= steps; i++) {
    const by = y0 + (span * i) / (steps + 1);
    emitBox(buf, f, u - 0.075, u + 0.075, by - 0.03, by + 0.03, wFace, wPipe + 0.06, bracketCol, { baseY });
  }
}

/** Emits a small wall-mounted electrical/gas utility meter box (`caja de contador`). */
export function emitWallMeterBox(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u: number,
  yBot: number,
  wFace: number,
  boxCol: RGB,
  windowCol: RGB = [0.16, 0.19, 0.22],
  width = 0.34,
  height = 0.44,
  depth = 0.12,
  baseY = f.floorY
): void {
  const hu = width * 0.5;
  emitBox(buf, f, u - hu, u + hu, yBot, yBot + height, wFace, wFace + depth, boxCol, { baseY });
  emitFrontPanel(
    buf,
    f,
    u - hu * 0.55,
    u + hu * 0.55,
    yBot + height * 0.52,
    yBot + height * 0.80,
    wFace + depth + 0.01,
    windowCol,
    baseY
  );
}

/** Emits a horizontal roll-up metal shutter housing box over a shopfront bay. */
export function emitWallShutterBox(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u0: number,
  u1: number,
  yBot: number,
  wFace: number,
  housingCol: RGB,
  slatCol: RGB,
  closedHeight = 0,
  baseY = f.floorY
): void {
  emitBox(buf, f, u0, u1, yBot, yBot + 0.30, wFace, wFace + 0.24, housingCol, { baseY });
  if (closedHeight > 0.2) {
    emitFrontPanel(buf, f, u0 + 0.05, u1 - 0.05, yBot - closedHeight, yBot, wFace + 0.04, slatCol, baseY);
  }
}

/** Emits a grounded protective wall plinth / zócalo with optional beveled cap rail. */
export function emitWallSoclePlinth(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u0: number,
  u1: number,
  yBot: number,
  height: number,
  wFace: number,
  plinthCol: RGB,
  capCol: RGB,
  depth = 0.06,
  baseY = f.floorY,
  styleNorm = 1.0
): void {
  const capH = Math.min(0.10, height * 0.14);
  emitBox(buf, f, u0, u1, yBot, yBot + height - capH, wFace - 0.02, wFace + depth, plinthCol, {
    baseY,
    styleNorm,
    top: false,
  });
  emitBox(buf, f, u0 - 0.01, u1 + 0.01, yBot + height - capH, yBot + height, wFace - 0.02, wFace + depth + 0.025, capCol, {
    baseY,
    styleNorm: 0,
  });
}
