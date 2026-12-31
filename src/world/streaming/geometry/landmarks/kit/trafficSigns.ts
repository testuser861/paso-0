import type { ArchLayerBuffer } from '../../../../../game3d/buildingArchitecture';
import {
  emitBox,
  emitOrientedDisc,
  type LandmarkLocalFrame,
  type RGB,
} from './core';

/**
 * Reusable Colombian traffic sign & street-nomenclature geometry builders.
 * Covers regulatory (SR-*), warning (SP-*), informational (SI-*), bus-stop, and
 * corner street-name plaques using shared vertex-colored ArchLayerBuffer (0 extra draw calls).
 *
 * NOTE: Catalog & builders only — not auto-placed anywhere on the map yet.
 */

export type TrafficSignKind =
  | 'sr_pare'              // Octagonal red STOP sign (SR-01)
  | 'sr_prohibido_parquear' // Circular red/white NO PARKING (SR-28)
  | 'sr_velocidad'         // Circular red/white speed limit (SR-30)
  | 'sr_sentido_unico'     // Horizontal black/white ONE WAY arrow (SR-38)
  | 'sp_peatones'          // Yellow diamond pedestrian crossing warning (SP-46)
  | 'sp_reductor'          // Yellow diamond speed hump warning (SP-25)
  | 'si_paradero'          // Blue/white public transit stop sign
  | 'nomenclatura';        // Vertical corner street-name plaque (Calle / Carrera)

export interface TrafficSignSpec {
  id: TrafficSignKind;
  code: string;
  label: string;
  plateShape: 'octagon' | 'disc' | 'diamond' | 'rect_h' | 'rect_v';
  primaryCol: RGB;
  borderCol: RGB;
  symbolCol: RGB;
  /** Standard Colombian pole mounting height from sidewalk surface to plate center (m). */
  mountHeightM: number;
  plateWidthM: number;
  plateHeightM: number;
  typicalPlacement: string;
}

const C_RED: RGB = [0.78, 0.14, 0.14];
const C_YELLOW: RGB = [0.95, 0.76, 0.10];
const C_BLUE: RGB = [0.12, 0.34, 0.74];
const C_WHITE: RGB = [0.95, 0.95, 0.93];
const C_BLACK: RGB = [0.10, 0.11, 0.13];
const C_POLE_GALV: RGB = [0.62, 0.64, 0.67];

export const TRAFFIC_SIGN_SPECS: Readonly<Record<TrafficSignKind, TrafficSignSpec>> = {
  sr_pare: {
    id: 'sr_pare',
    code: 'SR-01',
    label: 'Pare',
    plateShape: 'octagon',
    primaryCol: C_RED,
    borderCol: C_WHITE,
    symbolCol: C_WHITE,
    mountHeightM: 2.35,
    plateWidthM: 0.75,
    plateHeightM: 0.75,
    typicalPlacement: 'Esquina de intersección sin semáforo, 0.50–0.80 m del sardinel, cara hacia el flujo entrante.',
  },
  sr_prohibido_parquear: {
    id: 'sr_prohibido_parquear',
    code: 'SR-28',
    label: 'Prohibido Parquear',
    plateShape: 'disc',
    primaryCol: C_WHITE,
    borderCol: C_RED,
    symbolCol: C_BLACK,
    mountHeightM: 2.30,
    plateWidthM: 0.65,
    plateHeightM: 0.65,
    typicalPlacement: 'Borde de acera en tramos comerciales, frente a iglesias, bancos o bahías de carga (cada 35–60 m).',
  },
  sr_velocidad: {
    id: 'sr_velocidad',
    code: 'SR-30',
    label: 'Velocidad Máxima',
    plateShape: 'disc',
    primaryCol: C_WHITE,
    borderCol: C_RED,
    symbolCol: C_BLACK,
    mountHeightM: 2.35,
    plateWidthM: 0.65,
    plateHeightM: 0.65,
    typicalPlacement: 'Avenidas, zonas escolares y aproximación a reductores de velocidad (15–25 m antes).',
  },
  sr_sentido_unico: {
    id: 'sr_sentido_unico',
    code: 'SR-38',
    label: 'Sentido Único',
    plateShape: 'rect_h',
    primaryCol: C_BLACK,
    borderCol: C_WHITE,
    symbolCol: C_WHITE,
    mountHeightM: 2.40,
    plateWidthM: 0.85,
    plateHeightM: 0.28,
    typicalPlacement: 'Esquinas de calles unidireccionales, perpendicular al flujo de la vía transversal.',
  },
  sp_peatones: {
    id: 'sp_peatones',
    code: 'SP-46',
    label: 'Zona Peatonal / Cebra',
    plateShape: 'diamond',
    primaryCol: C_YELLOW,
    borderCol: C_BLACK,
    symbolCol: C_BLACK,
    mountHeightM: 2.35,
    plateWidthM: 0.72,
    plateHeightM: 0.72,
    typicalPlacement: '15–30 m antes de pasos cebra, parques principales, escuelas o iglesias.',
  },
  sp_reductor: {
    id: 'sp_reductor',
    code: 'SP-25',
    label: 'Reductor / Resalto',
    plateShape: 'diamond',
    primaryCol: C_YELLOW,
    borderCol: C_BLACK,
    symbolCol: C_BLACK,
    mountHeightM: 2.35,
    plateWidthM: 0.72,
    plateHeightM: 0.72,
    typicalPlacement: '10–25 m antes de cada resalto parabólico o paso peatonal elevado.',
  },
  si_paradero: {
    id: 'si_paradero',
    code: 'SI-04',
    label: 'Paradero de Bus',
    plateShape: 'rect_v',
    primaryCol: C_BLUE,
    borderCol: C_WHITE,
    symbolCol: C_WHITE,
    mountHeightM: 2.45,
    plateWidthM: 0.56,
    plateHeightM: 0.78,
    typicalPlacement: 'Borde exterior de acera en rutas de buses/colectivos, lejos de esquinas (>= 8 m del cruce).',
  },
  nomenclatura: {
    id: 'nomenclatura',
    code: 'NOM',
    label: 'Placa de Nomenclatura Vial',
    plateShape: 'rect_h',
    primaryCol: C_BLUE,
    borderCol: C_WHITE,
    symbolCol: C_WHITE,
    mountHeightM: 2.65,
    plateWidthM: 0.72,
    plateHeightM: 0.24,
    typicalPlacement: 'Esquinas de manzana, montada en poste propio o adosada a fachada a 2.6–3.1 m.',
  },
};

export interface TrafficSignOptions {
  /** Base Y reference (defaults to `f.floorY`). */
  baseY?: number;
  /** Pole metal tint. */
  poleCol?: RGB;
  /** Optional custom mounting height override (m). */
  mountHeightM?: number;
  /** Scale multiplier for distance legibility (default 1.0). */
  scale?: number;
  /** Optional black/white reflective sleeve stripes on the lower pole. */
  reflectiveSleeves?: boolean;
}

/**
 * Emits a grounded vertical traffic sign facing outward along `(du, dw)` (typically `+w` toward street).
 */
export function emitTrafficSign(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  kind: TrafficSignKind,
  cu: number,
  yBot: number,
  cw: number,
  du = 0,
  dw = 1,
  opts: TrafficSignOptions = {}
): void {
  const spec = TRAFFIC_SIGN_SPECS[kind];
  const baseY = opts.baseY ?? f.floorY;
  const scale = opts.scale ?? 1.0;
  const poleCol = opts.poleCol ?? C_POLE_GALV;
  const mountH = (opts.mountHeightM ?? spec.mountHeightM) * scale;
  const plateCenterY = yBot + mountH;
  const plateTopY = plateCenterY + spec.plateHeightM * 0.5 * scale;

  // Pole flange & cylindrical-feel square galvanized shaft
  emitBox(buf, f, cu - 0.08 * scale, cu + 0.08 * scale, yBot, yBot + 0.05 * scale, cw - 0.08 * scale, cw + 0.08 * scale, poleCol, { baseY, top: false });
  emitBox(buf, f, cu - 0.032 * scale, cu + 0.032 * scale, yBot + 0.05 * scale, plateTopY - 0.04 * scale, cw - 0.032 * scale, cw + 0.032 * scale, poleCol, { baseY });

  if (opts.reflectiveSleeves) {
    for (let i = 0; i < 3; i++) {
      const sy0 = yBot + (0.65 + i * 0.24) * scale;
      emitBox(
        buf,
        f,
        cu - 0.038 * scale,
        cu + 0.038 * scale,
        sy0,
        sy0 + 0.12 * scale,
        cw - 0.038 * scale,
        cw + 0.038 * scale,
        i % 2 === 0 ? C_WHITE : C_BLACK,
        { baseY }
      );
    }
  }

  // Normalize facing direction
  const len = Math.hypot(du, dw) || 1;
  const fu = du / len;
  const fw = dw / len;
  const tu = -fw;
  const tw = fu;

  const pu = cu + fu * 0.048 * scale;
  const pw = cw + fw * 0.048 * scale;
  const halfW = spec.plateWidthM * 0.5 * scale;
  const halfH = spec.plateHeightM * 0.5 * scale;

  if (spec.plateShape === 'octagon') {
    emitOrientedDisc(buf, f, pu, plateCenterY, pw, halfW, fu, fw, spec.borderCol, 8, baseY, true);
    emitOrientedDisc(buf, f, pu + fu * 0.012 * scale, plateCenterY, pw + fw * 0.012 * scale, halfW * 0.88, fu, fw, spec.primaryCol, 8, baseY);
    // Crisp horizontal lettering bar representing "PARE"
    emitBox(
      buf,
      f,
      pu + fu * 0.02 * scale - Math.abs(tu) * halfW * 0.56 - 0.012 * scale,
      pu + fu * 0.02 * scale + Math.abs(tu) * halfW * 0.56 + 0.012 * scale,
      plateCenterY - 0.08 * scale,
      plateCenterY + 0.08 * scale,
      pw + fw * 0.02 * scale - Math.abs(tw) * halfW * 0.56 - 0.012 * scale,
      pw + fw * 0.02 * scale + Math.abs(tw) * halfW * 0.56 + 0.012 * scale,
      spec.symbolCol,
      { baseY }
    );
    return;
  }

  if (spec.plateShape === 'disc') {
    emitOrientedDisc(buf, f, pu, plateCenterY, pw, halfW, fu, fw, spec.borderCol, 12, baseY, true);
    emitOrientedDisc(buf, f, pu + fu * 0.012 * scale, plateCenterY, pw + fw * 0.012 * scale, halfW * 0.78, fu, fw, spec.primaryCol, 12, baseY);
    // Central symbol glyph + slash accent for SR-28
    emitBox(
      buf,
      f,
      pu + fu * 0.022 * scale - 0.08 * scale,
      pu + fu * 0.022 * scale + 0.08 * scale,
      plateCenterY - 0.12 * scale,
      plateCenterY + 0.12 * scale,
      pw + fw * 0.022 * scale - 0.08 * scale,
      pw + fw * 0.022 * scale + 0.08 * scale,
      spec.symbolCol,
      { baseY }
    );
    if (kind === 'sr_prohibido_parquear') {
      emitBox(
        buf,
        f,
        pu + fu * 0.028 * scale - 0.16 * scale,
        pu + fu * 0.028 * scale + 0.16 * scale,
        plateCenterY - 0.03 * scale,
        plateCenterY + 0.03 * scale,
        pw + fw * 0.028 * scale - 0.16 * scale,
        pw + fw * 0.028 * scale + 0.16 * scale,
        C_RED,
        { baseY }
      );
    }
    return;
  }

  if (spec.plateShape === 'diamond') {
    // 4-segment oriented disc rotated 45° naturally gives a crisp diamond!
    emitOrientedDisc(buf, f, pu, plateCenterY, pw, halfW * 1.18, fu, fw, spec.borderCol, 4, baseY, true);
    emitOrientedDisc(buf, f, pu + fu * 0.012 * scale, plateCenterY, pw + fw * 0.012 * scale, halfW * 1.04, fu, fw, spec.primaryCol, 4, baseY);
    emitBox(
      buf,
      f,
      pu + fu * 0.022 * scale - 0.09 * scale,
      pu + fu * 0.022 * scale + 0.09 * scale,
      plateCenterY - 0.10 * scale,
      plateCenterY + 0.10 * scale,
      pw + fw * 0.022 * scale - 0.09 * scale,
      pw + fw * 0.022 * scale + 0.09 * scale,
      spec.symbolCol,
      { baseY }
    );
    return;
  }

  // Rectangular plates (rect_h / rect_v)
  const extU = Math.abs(tu) * halfW + Math.abs(fu) * 0.025 * scale;
  const extW = Math.abs(tw) * halfW + Math.abs(fw) * 0.025 * scale;
  emitBox(buf, f, pu - extU, pu + extU, plateCenterY - halfH, plateCenterY + halfH, pw - extW, pw + extW, spec.borderCol, { baseY });
  emitBox(
    buf,
    f,
    pu + fu * 0.01 * scale - extU * 0.90,
    pu + fu * 0.01 * scale + extU * 0.90,
    plateCenterY - halfH * 0.86,
    plateCenterY + halfH * 0.86,
    pw + fw * 0.01 * scale - extW * 0.90,
    pw + fw * 0.01 * scale + extW * 0.90,
    spec.primaryCol,
    { baseY }
  );
  emitBox(
    buf,
    f,
    pu + fu * 0.018 * scale - extU * 0.65,
    pu + fu * 0.018 * scale + extU * 0.65,
    plateCenterY - halfH * 0.24,
    plateCenterY + halfH * 0.24,
    pw + fw * 0.018 * scale - extW * 0.65,
    pw + fw * 0.018 * scale + extW * 0.65,
    spec.symbolCol,
    { baseY }
  );
}
