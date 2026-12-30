import type { ArchLayerBuffer } from '../../../../game3d/buildingArchitecture';
import {
  PARQUE_MONUMENTS,
  PARQUE_PRINCIPAL_ANCHOR_OSM_ID,
  PARQUE_SIDE_KIOSKS,
  resolveParquePrincipalCenterFromPts,
} from '../../../../game/parquePrincipalLayout';
import type { DecodedHeightGrid, TileBuilding } from '../../types';
import {
  BUILDING_BURY_DEPTH_M,
  dmToGameY,
  type FastLayerBuffer,
} from '../common';
import { sampleLocalTileHeightY } from '../terrain';
import {
  STYLE_STUCCO,
  emitBox,
  emitFastBox,
  emitFastOctagonalDrum,
  emitOctagonalDrum,
  pushArchQuad,
  pushArchTri,
  toWorld,
  toWorldDir,
  type LandmarkLocalFrame,
  type RGB,
  type Vec3,
} from './kit';

export { PARQUE_PRINCIPAL_ANCHOR_OSM_ID };

// --- Palette derived from the 5 Street View photos (ago 2025) of Parque Principal de Caldas ---
const C_STONE_LIGHT: RGB = [0.76, 0.75, 0.72]; // concrete retaining planter walls, benches, podium
const C_STONE_WARM: RGB = [0.80, 0.78, 0.73]; // coping lips, steps, pedestal slabs
const C_STONE_DARK: RGB = [0.58, 0.57, 0.55]; // shaded plinth bases & risers
const C_PLAZA_TILE: RGB = [0.79, 0.77, 0.73]; // raised east corner terrace decks
const C_WOOD_GOLD: RGB = [0.68, 0.45, 0.22]; // central gazebo columns & ornate balustrade
const C_WOOD_DARK: RGB = [0.34, 0.21, 0.12]; // dark timber soffit beams, gazebo deck edge, kiosks
const C_DECK_FLOOR: RGB = [0.60, 0.42, 0.24]; // warm wooden gazebo platform deck
const C_SOFFIT_CREAM: RGB = [0.84, 0.79, 0.68]; // pale interior ceiling underside of gazebo
const C_ROOF_GREEN: RGB = [0.16, 0.27, 0.18]; // iconic dark forest-green gazebo & kiosk roofs
const C_ROOF_GREEN_ALT: RGB = [0.13, 0.23, 0.15]; // alternating roof facet depth shading
const C_ROOF_TRIM_GREEN: RGB = [0.11, 0.19, 0.13]; // scalloped hanging valance trim
const C_IRON_BLACK: RGB = [0.11, 0.12, 0.13]; // wrought-iron perimeter fences & lamp posts
const C_GRASS_RICH: RGB = [0.24, 0.42, 0.19]; // lush green raised planter lawn beds
const C_GRASS_ALT: RGB = [0.28, 0.46, 0.21]; // sun-warmed foliage/turf patch variation
const C_SOIL_DARK: RGB = [0.24, 0.18, 0.12]; // tree-ring earth inside alcorques
const C_GLASS_DARK: RGB = [0.11, 0.14, 0.17]; // service windows on west mini-kiosks
const C_BRONZE: RGB = [0.24, 0.20, 0.16]; // monumental bronze busts & plaques
const C_BRASS_GOLD: RGB = [0.82, 0.66, 0.26]; // gazebo finial spire & shield gold
const C_FLAG_YELLOW: RGB = [0.92, 0.76, 0.14]; // Colombian shield emblem on SE monument
const C_FLAG_BLUE: RGB = [0.10, 0.24, 0.62];
const C_FLAG_RED: RGB = [0.78, 0.16, 0.18];
const C_LAMP_GLOW: RGB = [0.96, 0.92, 0.78]; // park lamp diffuser lens
const C_KIOSK_ACCENT: RGB = [0.78, 0.24, 0.18]; // warm snack/lottery menu panel on west kiosks
const C_FLOWER_RED: RGB = [0.78, 0.22, 0.24]; // ornamental shrub blooms in central ring

interface ParqueFrame extends LandmarkLocalFrame {
  sampleY: (u: number, w: number) => number;
}

/**
 * Resolves the world-aligned local frame centered on the octagonal central gazebo (`1305538499`):
 *   +u -> East (Cra. 49)
 *   +w -> South (Calle 130 Sur)
 */
export function resolveParquePrincipalFrame(
  anchor: TileBuilding,
  gradedGrid?: DecodedHeightGrid,
  tileSizeM = 500
): ParqueFrame {
  const poly = anchor.polyDm;
  const pts: Array<[number, number]> = [];
  for (let i = 0; i + 1 < poly.length; i += 2) {
    pts.push([poly[i] * 0.1, poly[i + 1] * 0.1]);
  }
  const { cx, cz } = resolveParquePrincipalCenterFromPts(pts);
  const fallbackY = dmToGameY(anchor.baseYdm);
  const sampleY = (u: number, w: number): number => {
    if (!gradedGrid) return fallbackY;
    return sampleLocalTileHeightY(gradedGrid, tileSizeM, cx + u, cz + w);
  };
  const floorY = sampleY(0, 0);
  let minY = floorY;
  for (const uS of [-24, -12, 0, 12, 24]) {
    for (const wS of [-24, -12, 0, 12, 24]) {
      const sy = sampleY(uS, wS);
      if (sy < minY) minY = sy;
    }
  }
  return {
    ox: cx,
    oz: cz,
    ux: 1,
    uz: 0,
    wx: 0,
    wz: 1,
    floorY,
    buryY: minY - BUILDING_BURY_DEPTH_M,
    sampleY,
  };
}

/** Emits a scalloped dark-green valance (`alero calado`) along all 8 sides of an octagonal eave. */
function emitOctagonalScallopedValance(
  buf: ArchLayerBuffer,
  f: ParqueFrame,
  cu: number,
  cw: number,
  radius: number,
  yTop: number,
  drop: number,
  tabsPerSide: number,
  col: RGB,
  baseY: number
): void {
  const segs = 8;
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2 + Math.PI / segs;
    const a1 = ((i + 1) / segs) * Math.PI * 2 + Math.PI / segs;
    const am = (a0 + a1) * 0.5;
    const n = toWorldDir(f, Math.cos(am), 0, Math.sin(am));
    const u0 = cu + Math.cos(a0) * radius;
    const w0 = cw + Math.sin(a0) * radius;
    const u1 = cu + Math.cos(a1) * radius;
    const w1 = cw + Math.sin(a1) * radius;
    // Continuous upper fascia strip
    const bandDrop = drop * 0.48;
    pushArchQuad(
      buf,
      toWorld(f, u0, yTop - bandDrop, w0, baseY),
      toWorld(f, u1, yTop - bandDrop, w1, baseY),
      toWorld(f, u1, yTop, w1, baseY),
      toWorld(f, u0, yTop, w0, baseY),
      n, 0, 0, 1, 1, col, 0.9, 1.0
    );
    // Scalloped hanging pointed tabs along the bottom of each edge
    for (let t = 0; t < tabsPerSide; t++) {
      const s0 = t / tabsPerSide;
      const s1 = (t + 1) / tabsPerSide;
      const sm = (s0 + s1) * 0.5;
      const tu0 = u0 + (u1 - u0) * (s0 + 0.06 / tabsPerSide);
      const tw0 = w0 + (w1 - w0) * (s0 + 0.06 / tabsPerSide);
      const tu1 = u0 + (u1 - u0) * (s1 - 0.06 / tabsPerSide);
      const tw1 = w0 + (w1 - w0) * (s1 - 0.06 / tabsPerSide);
      const tum = u0 + (u1 - u0) * sm;
      const twm = w0 + (w1 - w0) * sm;
      pushArchTri(
        buf,
        toWorld(f, tu0, yTop - bandDrop, tw0, baseY),
        toWorld(f, tum, yTop - drop, twm, baseY),
        toWorld(f, tu1, yTop - bandDrop, tw1, baseY),
        n, 0, 0, 0.5, 1, 1, 0, col
      );
    }
  }
}

/** Emits a downward-facing octagonal roof soffit so looking up inside the gazebo looks rich. */
function emitOctagonalSoffit(
  buf: ArchLayerBuffer,
  f: ParqueFrame,
  cu: number,
  cw: number,
  rOuter: number,
  rInner: number,
  yOuter: number,
  yInner: number,
  col: RGB,
  baseY: number
): void {
  const segs = 8;
  const nDown: Vec3 = { x: 0, y: -1, z: 0 };
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2 + Math.PI / segs;
    const a1 = ((i + 1) / segs) * Math.PI * 2 + Math.PI / segs;
    pushArchQuad(
      buf,
      toWorld(f, cu + Math.cos(a0) * rOuter, yOuter, cw + Math.sin(a0) * rOuter, baseY),
      toWorld(f, cu + Math.cos(a1) * rOuter, yOuter, cw + Math.sin(a1) * rOuter, baseY),
      toWorld(f, cu + Math.cos(a1) * rInner, yInner, cw + Math.sin(a1) * rInner, baseY),
      toWorld(f, cu + Math.cos(a0) * rInner, yInner, cw + Math.sin(a0) * rInner, baseY),
      nDown, 0, 0, 1, 1, col, 0.85, 0.92
    );
  }
}

/** Emits a straight run of black wrought-iron park fencing (`reja negra`). */
function emitFenceRun(
  buf: ArchLayerBuffer,
  f: ParqueFrame,
  u0: number,
  w0: number,
  u1: number,
  w1: number,
  yBot: number,
  height: number,
  col: RGB,
  baseY: number
): void {
  const du = u1 - u0;
  const dw = w1 - w0;
  const len = Math.hypot(du, dw);
  if (len < 0.25) return;
  const tu = du / len;
  const tw = dw / len;
  const thick = 0.045;
  const postStep = Math.max(2, Math.round(len / 0.42));

  // Top & bottom horizontal rails
  const emitSegmentRail = (ry: number, rh: number): void => {
    const nu = -tw * thick;
    const nw = tu * thick;
    const nSide1 = toWorldDir(f, -tw, 0, tu);
    const nSide2 = toWorldDir(f, tw, 0, -tu);
    pushArchQuad(
      buf,
      toWorld(f, u0 + nu, ry, w0 + nw, baseY),
      toWorld(f, u1 + nu, ry, w1 + nw, baseY),
      toWorld(f, u1 + nu, ry + rh, w1 + nw, baseY),
      toWorld(f, u0 + nu, ry + rh, w0 + nw, baseY),
      nSide1, 0, 0, 1, 1, col
    );
    pushArchQuad(
      buf,
      toWorld(f, u1 - nu, ry, w1 - nw, baseY),
      toWorld(f, u0 - nu, ry, w0 - nw, baseY),
      toWorld(f, u0 - nu, ry + rh, w0 - nw, baseY),
      toWorld(f, u1 - nu, ry + rh, w1 - nw, baseY),
      nSide2, 0, 0, 1, 1, col
    );
    pushArchQuad(
      buf,
      toWorld(f, u0 + nu, ry + rh, w0 + nw, baseY),
      toWorld(f, u1 + nu, ry + rh, w1 + nw, baseY),
      toWorld(f, u1 - nu, ry + rh, w1 - nw, baseY),
      toWorld(f, u0 - nu, ry + rh, w0 - nw, baseY),
      { x: 0, y: 1, z: 0 }, 0, 0, 1, 1, col
    );
  };
  emitSegmentRail(yBot + 0.14, 0.055);
  emitSegmentRail(yBot + height - 0.06, 0.06);

  // Vertical pickets & end posts
  for (let i = 0; i <= postStep; i++) {
    const t = i / postStep;
    const pu = u0 + du * t;
    const pw = w0 + dw * t;
    const isEnd = i === 0 || i === postStep;
    const r = isEnd ? 0.045 : 0.022;
    emitBox(buf, f, pu - r, pu + r, yBot, yBot + height + (isEnd ? 0.05 : 0), pw - r, pw + r, col, { baseY });
  }
}

/**
 * Hero centerpiece: El Quiosco Central del Parque Principal de Caldas (`1305538499`).
 * Features an octagonal stone podium with cardinal steps, warm golden-ochre timber columns &
 * balustrade, broad dark forest-green scalloped hipped roof, raised louvered lantern cupola,
 * brass finial spire, and a landscaped perimeter ring garden with black iron picket fence.
 */
function emitCentralGazebo(
  f: ParqueFrame,
  wallsBuf: ArchLayerBuffer,
  trimBuf: ArchLayerBuffer,
  roofBuf: FastLayerBuffer
): void {
  const baseY = f.floorY;
  const minCornerY = Math.min(
    f.sampleY(-4.5, -4.5),
    f.sampleY(4.5, -4.5),
    f.sampleY(-4.5, 4.5),
    f.sampleY(4.5, 4.5)
  );
  const buryRel = Math.min(-0.85, minCornerY - baseY - 0.55);

  const podiumTop = 1.02;
  const colBot = podiumTop;
  const colTop = 4.18;

  // 1) Landscaped central garden ring & iron picket fence (4 cardinal walkway openings)
  const ringR = 7.25;
  const ringInnerR = 4.65;
  const nUp: Vec3 = { x: 0, y: 1, z: 0 };
  const segs = 8;
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2 + Math.PI / segs;
    const a1 = ((i + 1) / segs) * Math.PI * 2 + Math.PI / segs;
    const am = (a0 + a1) * 0.5;
    const isCardinalOpen = i === 1 || i === 3 || i === 5 || i === 7; // S, W, N, E walkways
    if (isCardinalOpen) continue;

    // Low concrete curb edge around the green garden bed
    const cx0 = Math.cos(a0) * ringR;
    const cz0 = Math.sin(a0) * ringR;
    const cx1 = Math.cos(a1) * ringR;
    const cz1 = Math.sin(a1) * ringR;
    const ix0 = Math.cos(a0) * ringInnerR;
    const iz0 = Math.sin(a0) * ringInnerR;
    const ix1 = Math.cos(a1) * ringInnerR;
    const iz1 = Math.sin(a1) * ringInnerR;
    const nOut = toWorldDir(f, Math.cos(am), 0, Math.sin(am));
    const curbH = 0.42;
    const localBury = Math.min(-0.6, Math.min(f.sampleY(cx0, cz0), f.sampleY(cx1, cz1)) - baseY - 0.35);

    pushArchQuad(
      trimBuf,
      toWorld(f, cx0, localBury, cz0, baseY),
      toWorld(f, cx1, localBury, cz1, baseY),
      toWorld(f, cx1, curbH, cz1, baseY),
      toWorld(f, cx0, curbH, cz0, baseY),
      nOut, 0, 0, 1, 1, C_STONE_LIGHT
    );
    // Lush lawn ring bed + crimson floral clusters
    pushArchQuad(
      wallsBuf,
      toWorld(f, cx0, curbH - 0.04, cz0, baseY),
      toWorld(f, cx1, curbH - 0.04, cz1, baseY),
      toWorld(f, ix1, curbH - 0.04, iz1, baseY),
      toWorld(f, ix0, curbH - 0.04, iz0, baseY),
      nUp, 0, 0, 1, 1, i % 2 === 0 ? C_GRASS_RICH : C_GRASS_ALT, 0.96, 1.0, STYLE_STUCCO
    );
    const flU = (cx0 + cx1 + ix0 + ix1) * 0.25;
    const flW = (cz0 + cz1 + iz0 + iz1) * 0.25;
    emitBox(trimBuf, f, flU - 0.38, flU + 0.38, curbH - 0.02, curbH + 0.24, flW - 0.38, flW + 0.38, C_FLOWER_RED, { baseY });
    // Black iron perimeter fence along the outer curb
    emitFenceRun(trimBuf, f, cx0 * 0.985, cz0 * 0.985, cx1 * 0.985, cz1 * 0.985, curbH, 0.88, C_IRON_BLACK, baseY);
  }

  // 2) Elevated octagonal stone podium + coping lip + warm wooden floor deck
  emitOctagonalDrum(wallsBuf, f, 0, 0, 4.18, 4.12, buryRel, podiumTop - 0.14, C_STONE_LIGHT, C_STONE_DARK, false, baseY);
  emitOctagonalDrum(trimBuf, f, 0, 0, 4.30, 4.26, podiumTop - 0.14, podiumTop + 0.02, C_STONE_WARM, C_STONE_LIGHT, true, baseY);
  emitOctagonalDrum(trimBuf, f, 0, 0, 3.88, 3.88, podiumTop + 0.02, podiumTop + 0.06, C_DECK_FLOOR, C_WOOD_GOLD, true, baseY);

  // Wide stone entrance steps on South (+w, facing Cll. 130 Sur) & North (-w, facing Cll. 129 Sur)
  for (const sgn of [1, -1] as const) {
    for (let st = 0; st < 4; st++) {
      const syTop = podiumTop - st * 0.24;
      const wStart = sgn * (3.85 + st * 0.36);
      const wEnd = sgn * (4.26 + st * 0.36);
      emitBox(trimBuf, f, -1.35, 1.35, buryRel * 0.65, syTop, Math.min(wStart, wEnd), Math.max(wStart, wEnd), C_STONE_WARM, { baseY });
    }
    // Flanking low cheek walls
    for (const side of [-1, 1] as const) {
      emitBox(trimBuf, f, side * 1.35, side * 1.56, buryRel * 0.65, podiumTop + 0.14, Math.min(sgn * 3.85, sgn * 5.28), Math.max(sgn * 3.85, sgn * 5.28), C_STONE_LIGHT, { baseY });
    }
  }

  // 3) 8 warm golden-brown timber columns + ornate balustrade railing (South & North bays open)
  const colR = 3.55;
  const vertU: number[] = [];
  const vertW: number[] = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2 + Math.PI / segs;
    const cu = Math.cos(a) * colR;
    const cw = Math.sin(a) * colR;
    vertU.push(cu);
    vertW.push(cw);
    // Stone base plinth + lower dark collar + golden timber shaft + flared bracket capital
    emitBox(trimBuf, f, cu - 0.17, cu + 0.17, colBot, colBot + 0.22, cw - 0.17, cw + 0.17, C_STONE_WARM, { baseY });
    emitBox(trimBuf, f, cu - 0.125, cu + 0.125, colBot + 0.22, colBot + 0.96, cw - 0.125, cw + 0.125, C_WOOD_DARK, { baseY });
    emitBox(trimBuf, f, cu - 0.105, cu + 0.105, colBot + 0.96, colTop - 0.28, cw - 0.105, cw + 0.105, C_WOOD_GOLD, { baseY });
    emitBox(trimBuf, f, cu - 0.18, cu + 0.18, colTop - 0.28, colTop, cw - 0.18, cw + 0.18, C_WOOD_DARK, { baseY });
  }

  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % segs;
    const u0 = vertU[i], w0 = vertW[i];
    const u1 = vertU[j], w1 = vertW[j];
    const isStairOpening = i === 1 || i === 5; // South (+w) and North (-w) stair entrances
    if (!isStairOpening) {
      // Warm golden-ochre wooden balustrade railing
      emitFenceRun(trimBuf, f, u0, w0, u1, w1, colBot + 0.04, 0.92, C_WOOD_GOLD, baseY);
      // Heavy top cap handrail
      const midU = (u0 + u1) * 0.5;
      const midW = (w0 + w1) * 0.5;
      const len = Math.hypot(u1 - u0, w1 - w0);
      const tx = (u1 - u0) / len;
      const tz = (w1 - w0) / len;
      const nOut = toWorldDir(f, -tz, 0, tx);
      pushArchQuad(
        trimBuf,
        toWorld(f, u0, colBot + 0.94, w0, baseY),
        toWorld(f, u1, colBot + 0.94, w1, baseY),
        toWorld(f, u1, colBot + 1.03, w1, baseY),
        toWorld(f, u0, colBot + 1.03, w0, baseY),
        nOut, 0, 0, 1, 1, C_WOOD_DARK
      );
      emitBox(trimBuf, f, midU - 0.11, midU + 0.11, colBot + 0.04, colBot + 1.00, midW - 0.11, midW + 0.11, C_WOOD_DARK, { baseY });
    }
    // Upper architrave ring beam connecting all 8 column capitals
    emitBox(trimBuf, f, Math.min(u0, u1) - 0.10, Math.max(u0, u1) + 0.10, colTop - 0.04, colTop + 0.22, Math.min(w0, w1) - 0.10, Math.max(w0, w1) + 0.10, C_WOOD_GOLD, { baseY, top: false });
  }

  // 4) Iconic broad dark forest-green scalloped octagonal pyramidal roof + interior soffit
  const eaveR = 4.78;
  const eaveY = colTop + 0.04;
  const collarR = 1.18;
  const collarY = colTop + 2.02;
  emitFastOctagonalDrum(roofBuf, f, 0, 0, eaveR, collarR, eaveY, collarY, C_ROOF_GREEN, C_ROOF_GREEN_ALT, false, baseY);
  emitOctagonalSoffit(trimBuf, f, 0, 0, eaveR - 0.06, collarR - 0.10, eaveY + 0.02, collarY - 0.12, C_SOFFIT_CREAM, baseY);
  emitOctagonalScallopedValance(trimBuf, f, 0, 0, eaveR, eaveY + 0.04, 0.42, 5, C_ROOF_TRIM_GREEN, baseY);

  // 5) Raised octagonal vented cupola / lantern drum + dome + turned brass finial spire
  const cupBot = collarY - 0.08;
  const cupTop = collarY + 0.72;
  emitOctagonalDrum(trimBuf, f, 0, 0, 1.24, 1.24, cupBot, cupTop, C_WOOD_GOLD, C_WOOD_DARK, false, baseY);
  emitOctagonalDrum(trimBuf, f, 0, 0, 1.28, 1.28, cupBot + 0.14, cupTop - 0.12, C_WOOD_DARK, C_GLASS_DARK, false, baseY);
  emitFastOctagonalDrum(roofBuf, f, 0, 0, 1.56, 0.08, cupTop - 0.04, cupTop + 1.25, C_ROOF_GREEN, C_ROOF_GREEN_ALT, true, baseY);
  emitOctagonalScallopedValance(trimBuf, f, 0, 0, 1.56, cupTop, 0.20, 3, C_ROOF_TRIM_GREEN, baseY);
  // Brass orb & finial spire reaching ~8.85 m above plaza floor
  const spireBot = cupTop + 1.22;
  emitBox(trimBuf, f, -0.14, 0.14, spireBot, spireBot + 0.26, -0.14, 0.14, C_BRASS_GOLD, { baseY });
  emitBox(trimBuf, f, -0.05, 0.05, spireBot + 0.26, spireBot + 0.88, -0.05, 0.05, C_BRASS_GOLD, { baseY });
}

/**
 * Iconic small octagonal coffee/tinto/lotería kiosks along the Cra. 50 west edge (Photo 1).
 */
function emitSideOctagonalKiosk(
  f: ParqueFrame,
  wallsBuf: ArchLayerBuffer,
  trimBuf: ArchLayerBuffer,
  roofBuf: FastLayerBuffer,
  cu: number,
  cw: number,
  radius: number
): void {
  const baseY = f.sampleY(cu, cw);
  const buryRel = -0.95;
  const counterTop = 1.05;
  const eaveY = 2.45;

  // Octagonal concrete base counter + stone lip overhang
  emitOctagonalDrum(wallsBuf, f, cu, cw, radius * 0.84, radius * 0.82, buryRel, counterTop - 0.08, C_STONE_LIGHT, C_STONE_DARK, false, baseY);
  emitOctagonalDrum(trimBuf, f, cu, cw, radius * 0.90, radius * 0.90, counterTop - 0.08, counterTop + 0.04, C_STONE_WARM, C_STONE_LIGHT, true, baseY);
  // Glazed upper service booth + dark mullions + subtle warm snack/coffee poster panel
  emitOctagonalDrum(trimBuf, f, cu, cw, radius * 0.78, radius * 0.78, counterTop + 0.04, eaveY, C_GLASS_DARK, C_WOOD_DARK, false, baseY);
  emitBox(trimBuf, f, cu - 0.55, cu + 0.55, counterTop + 0.35, counterTop + 1.05, cw - radius * 0.80, cw - radius * 0.74, C_KIOSK_ACCENT, { baseY });
  // Broad octagonal dark-green pyramidal roof + scalloped valance trim + finial cap
  emitFastOctagonalDrum(roofBuf, f, cu, cw, radius * 1.18, 0.08, eaveY - 0.06, eaveY + 1.12, C_ROOF_GREEN, C_ROOF_GREEN_ALT, true, baseY);
  emitOctagonalScallopedValance(trimBuf, f, cu, cw, radius * 1.18, eaveY - 0.04, 0.24, 3, C_ROOF_TRIM_GREEN, baseY);
  emitBox(trimBuf, f, cu - 0.08, cu + 0.08, eaveY + 1.10, eaveY + 1.32, cw - 0.08, cw + 0.08, C_ROOF_TRIM_GREEN, { baseY });
}

/**
 * Raised concrete planter bed (`matera`) holding lush green grass, automatically buried down
 * on the downhill side so it sits cleanly on Caldas' natural ~4.5 m park slope.
 */
function emitRaisedPlanter(
  f: ParqueFrame,
  wallsBuf: ArchLayerBuffer,
  trimBuf: ArchLayerBuffer,
  u0: number,
  u1: number,
  w0: number,
  w1: number,
  wallHeightAboveHigh = 0.54
): void {
  const yMax = Math.max(
    f.sampleY(u0, w0),
    f.sampleY(u1, w0),
    f.sampleY(u0, w1),
    f.sampleY(u1, w1)
  );
  const yMin = Math.min(
    f.sampleY(u0, w0),
    f.sampleY(u1, w0),
    f.sampleY(u0, w1),
    f.sampleY(u1, w1)
  );
  const baseY = yMax;
  const buryRel = yMin - yMax - 0.55;
  const rimT = 0.22;

  // Solid concrete box (light gray) + coping cap lip
  emitBox(wallsBuf, f, u0, u1, buryRel, wallHeightAboveHigh - 0.09, w0, w1, C_STONE_LIGHT, { baseY, top: false });
  emitBox(trimBuf, f, u0 - 0.04, u1 + 0.04, wallHeightAboveHigh - 0.09, wallHeightAboveHigh, w0 - 0.04, w1 + 0.04, C_STONE_WARM, { baseY });
  // Recessed lush green lawn bed
  const nUp: Vec3 = { x: 0, y: 1, z: 0 };
  pushArchQuad(
    wallsBuf,
    toWorld(f, u0 + rimT, wallHeightAboveHigh - 0.04, w1 - rimT, baseY),
    toWorld(f, u1 - rimT, wallHeightAboveHigh - 0.04, w1 - rimT, baseY),
    toWorld(f, u1 - rimT, wallHeightAboveHigh - 0.04, w0 + rimT, baseY),
    toWorld(f, u0 + rimT, wallHeightAboveHigh - 0.04, w0 + rimT, baseY),
    nUp, 0, 0, 1, 1, C_GRASS_RICH, 0.94, 1.0, STYLE_STUCCO
  );
}

/** Modern curved-feel minimalist concrete park bench matching all 5 Street View photos (2025). */
function emitConcreteBench(
  f: ParqueFrame,
  trimBuf: ArchLayerBuffer,
  cu: number,
  cw: number,
  alongU: boolean
): void {
  const baseY = f.sampleY(cu, cw);
  const halfLen = 0.92;
  const halfDep = 0.28;
  const legH = 0.40;
  const slabH = 0.12;
  const bury = -0.35;

  if (alongU) {
    emitBox(trimBuf, f, cu - 0.62, cu - 0.44, bury, legH, cw - 0.20, cw + 0.20, C_STONE_DARK, { baseY, top: false });
    emitBox(trimBuf, f, cu + 0.44, cu + 0.62, bury, legH, cw - 0.20, cw + 0.20, C_STONE_DARK, { baseY, top: false });
    emitBox(trimBuf, f, cu - halfLen, cu + halfLen, legH, legH + slabH, cw - halfDep, cw + halfDep, C_STONE_WARM, { baseY });
  } else {
    emitBox(trimBuf, f, cu - 0.20, cu + 0.20, bury, legH, cw - 0.62, cw - 0.44, C_STONE_DARK, { baseY, top: false });
    emitBox(trimBuf, f, cu - 0.20, cu + 0.20, bury, legH, cw + 0.44, cw + 0.62, C_STONE_DARK, { baseY, top: false });
    emitBox(trimBuf, f, cu - halfDep, cu + halfDep, legH, legH + slabH, cw - halfLen, cw + halfLen, C_STONE_WARM, { baseY });
  }
}

/** Circular/octagonal concrete tree ring (`alcorque`) seated flush on the sloping plaza. */
function emitTreeRing(
  f: ParqueFrame,
  trimBuf: ArchLayerBuffer,
  cu: number,
  cw: number,
  radius = 1.42
): void {
  const baseY = f.sampleY(cu, cw);
  emitOctagonalDrum(trimBuf, f, cu, cw, radius, radius, -0.55, 0.42, C_STONE_LIGHT, C_STONE_WARM, true, baseY);
  emitOctagonalDrum(trimBuf, f, cu, cw, radius * 0.78, radius * 0.78, 0.36, 0.44, C_SOIL_DARK, C_GRASS_RICH, true, baseY);
}

/** Sleek slender dark-charcoal modern park lamp post (`luminaria`, Photos 1, 2, 4, 5). */
function emitParkLamp(
  f: ParqueFrame,
  trimBuf: ArchLayerBuffer,
  cu: number,
  cw: number
): void {
  const baseY = f.sampleY(cu, cw);
  emitBox(trimBuf, f, cu - 0.08, cu + 0.08, -0.35, 0.32, cw - 0.08, cw + 0.08, C_IRON_BLACK, { baseY, top: false });
  emitBox(trimBuf, f, cu - 0.045, cu + 0.045, 0.32, 4.35, cw - 0.045, cw + 0.045, C_IRON_BLACK, { baseY, top: false });
  emitBox(trimBuf, f, cu - 0.24, cu + 0.24, 4.32, 4.46, cw - 0.24, cw + 0.24, C_LAMP_GLOW, { baseY, top: false });
  emitBox(trimBuf, f, cu - 0.36, cu + 0.36, 4.46, 4.62, cw - 0.36, cw + 0.36, C_IRON_BLACK, { baseY });
}

/**
 * Corner monuments with sculpted dark-bronze busts (Photos 3 & 4):
 * - `shield_plinth` (SE corner): tall light-stone column + Colombian shield plaque + bust
 * - `tiered_octagonal` (NE corner): 3-tier octagonal stepped stone base + plinth + bust
 */
function emitMonument(
  f: ParqueFrame,
  wallsBuf: ArchLayerBuffer,
  trimBuf: ArchLayerBuffer,
  cu: number,
  cw: number,
  style: 'shield_plinth' | 'tiered_octagonal'
): void {
  const baseY = f.sampleY(cu, cw);
  const buryRel = -0.85;
  let bustBaseY = 2.42;

  if (style === 'shield_plinth') {
    emitBox(wallsBuf, f, cu - 0.62, cu + 0.62, buryRel, 0.32, cw - 0.62, cw + 0.62, C_STONE_DARK, { baseY });
    emitBox(wallsBuf, f, cu - 0.44, cu + 0.44, 0.32, 2.42, cw - 0.44, cw + 0.44, C_STONE_WARM, { baseY });
    // Iconic yellow-blue-red Colombian shield emblem on south face (+w)
    emitBox(trimBuf, f, cu - 0.19, cu + 0.19, 1.56, 1.72, cw + 0.44, cw + 0.49, C_FLAG_YELLOW, { baseY });
    emitBox(trimBuf, f, cu - 0.19, cu + 0.19, 1.43, 1.56, cw + 0.44, cw + 0.49, C_FLAG_BLUE, { baseY });
    emitBox(trimBuf, f, cu - 0.19, cu + 0.19, 1.31, 1.43, cw + 0.44, cw + 0.49, C_FLAG_RED, { baseY });
    bustBaseY = 2.42;
  } else {
    emitOctagonalDrum(wallsBuf, f, cu, cw, 1.55, 1.52, buryRel, 0.24, C_STONE_DARK, C_STONE_LIGHT, true, baseY);
    emitOctagonalDrum(wallsBuf, f, cu, cw, 1.24, 1.22, 0.24, 0.48, C_STONE_LIGHT, C_STONE_WARM, true, baseY);
    emitOctagonalDrum(trimBuf, f, cu, cw, 0.92, 0.90, 0.48, 0.72, C_STONE_WARM, C_STONE_LIGHT, true, baseY);
    emitBox(wallsBuf, f, cu - 0.36, cu + 0.36, 0.72, 2.18, cw - 0.36, cw + 0.36, C_STONE_WARM, { baseY });
    // Dark inscribed plaque on north/east corner
    emitBox(trimBuf, f, cu - 0.24, cu + 0.24, 1.15, 1.78, cw - 0.39, cw - 0.36, C_BRONZE, { baseY });
    bustBaseY = 2.18;
  }

  // Sculpted dark bronze bust (pedestal neck + broad shoulders + head)
  emitBox(trimBuf, f, cu - 0.16, cu + 0.16, bustBaseY, bustBaseY + 0.12, cw - 0.14, cw + 0.14, C_BRONZE, { baseY });
  emitBox(trimBuf, f, cu - 0.28, cu + 0.28, bustBaseY + 0.12, bustBaseY + 0.44, cw - 0.16, cw + 0.16, C_BRONZE, { baseY });
  emitBox(trimBuf, f, cu - 0.13, cu + 0.13, bustBaseY + 0.44, bustBaseY + 0.80, cw - 0.14, cw + 0.14, C_BRONZE, { baseY });
}

/** Raised east-corner concrete terrace decks bordered by black wrought-iron fencing (Photos 3 & 4). */
function emitEastCornerTerraces(
  f: ParqueFrame,
  wallsBuf: ArchLayerBuffer,
  trimBuf: ArchLayerBuffer
): void {
  // SE corner terrace overlooking Calle 130 Sur × Carrera 49
  {
    const baseY = f.sampleY(22.2, 18.8);
    const h = 0.72;
    emitBox(wallsBuf, f, 21.4, 24.4, -1.25, h - 0.06, 12.2, 21.6, C_STONE_LIGHT, { baseY, top: false });
    emitBox(trimBuf, f, 21.4, 24.4, h - 0.06, h, 12.2, 21.6, C_PLAZA_TILE, { baseY });
    emitFenceRun(trimBuf, f, 24.25, 12.35, 24.25, 21.45, h, 0.95, C_IRON_BLACK, baseY);
    emitFenceRun(trimBuf, f, 21.55, 21.45, 24.25, 21.45, h, 0.95, C_IRON_BLACK, baseY);
  }
  // NE corner terrace overlooking Calle 129 Sur × Carrera 49
  {
    const baseY = f.sampleY(22.2, -19.2);
    const h = 0.68;
    emitBox(wallsBuf, f, 21.4, 24.4, -1.25, h - 0.06, -21.8, -12.2, C_STONE_LIGHT, { baseY, top: false });
    emitBox(trimBuf, f, 21.4, 24.4, h - 0.06, h, -21.8, -12.2, C_PLAZA_TILE, { baseY });
    emitFenceRun(trimBuf, f, 24.25, -21.65, 24.25, -12.35, h, 0.95, C_IRON_BLACK, baseY);
    emitFenceRun(trimBuf, f, 21.55, -21.65, 24.25, -21.65, h, 0.95, C_IRON_BLACK, baseY);
  }
}

export function emitParquePrincipalNear(
  anchor: TileBuilding,
  wallsBuf: ArchLayerBuffer,
  trimBuf: ArchLayerBuffer,
  roofBuf: FastLayerBuffer,
  gradedGrid?: DecodedHeightGrid,
  tileSizeM = 500
): boolean {
  const f = resolveParquePrincipalFrame(anchor, gradedGrid, tileSizeM);

  // 1) Hero octagonal central gazebo + central garden ring
  emitCentralGazebo(f, wallsBuf, trimBuf, roofBuf);

  // 2) Two iconic octagonal dark-green-roofed kiosks along Cra. 50 (west side)
  for (const k of PARQUE_SIDE_KIOSKS) {
    emitSideOctagonalKiosk(f, wallsBuf, trimBuf, roofBuf, k.u, k.w, k.radius);
  }

  // 3) Four symmetrical quadrants of raised concrete planter beds (`materas`)
  //    framing wide open N/S/E/W axial walkways straight to the central gazebo
  // NW quadrant
  emitRaisedPlanter(f, wallsBuf, trimBuf, -17.8, -4.6, -22.2, -16.8);
  emitRaisedPlanter(f, wallsBuf, trimBuf, -16.8, -8.8, -15.6, -9.2);
  // NE quadrant
  emitRaisedPlanter(f, wallsBuf, trimBuf, 4.6, 17.8, -22.2, -16.8);
  emitRaisedPlanter(f, wallsBuf, trimBuf, 8.8, 16.8, -15.6, -9.2);
  // SW quadrant
  emitRaisedPlanter(f, wallsBuf, trimBuf, -17.8, -4.6, 16.8, 22.0);
  emitRaisedPlanter(f, wallsBuf, trimBuf, -16.8, -8.8, 9.2, 15.6);
  // SE quadrant
  emitRaisedPlanter(f, wallsBuf, trimBuf, 4.6, 17.8, 16.8, 22.0);
  emitRaisedPlanter(f, wallsBuf, trimBuf, 8.8, 16.8, 9.2, 15.6);

  // Four round concrete tree rings framing the diagonal corners of the central gazebo garden
  for (const [tu, tw] of [
    [-7.6, -7.8],
    [7.8, -7.6],
    [-7.8, 7.4],
    [7.6, 7.6],
  ] as const) {
    emitTreeRing(f, trimBuf, tu, tw, 1.48);
  }

  // 4) Modern concrete park benches lining axial walkways & perimeter
  for (const bu of [-13.5, -8.5, 8.5, 13.5]) {
    emitConcreteBench(f, trimBuf, bu, 23.2, true); // south edge (Cll. 130 Sur)
    emitConcreteBench(f, trimBuf, bu, -23.4, true); // north edge (Cll. 129 Sur)
  }
  for (const bw of [-16.0, -7.2, 7.2, 16.0]) {
    emitConcreteBench(f, trimBuf, -22.8, bw, false); // west edge (Cra. 50)
  }
  for (const bw of [-13.0, 13.0]) {
    emitConcreteBench(f, trimBuf, -3.5, bw, false); // flanking N/S walkways
    emitConcreteBench(f, trimBuf, 3.5, bw, false);
  }
  for (const bu of [-12.5, 12.5]) {
    emitConcreteBench(f, trimBuf, bu, -3.5, true); // flanking E/W walkways
    emitConcreteBench(f, trimBuf, bu, 3.5, true);
  }

  // 5) Two monumental corner bronze busts (SE Colombian shield plinth + NE tiered octagonal base)
  for (const m of PARQUE_MONUMENTS) {
    emitMonument(f, wallsBuf, trimBuf, m.u, m.w, m.style);
  }

  // 6) Raised east-corner terraces with black wrought-iron fencing (Cra. 49)
  emitEastCornerTerraces(f, wallsBuf, trimBuf);

  // 7) Sleek dark modern park lamps along the walkways & central ring
  for (const [lu, lw] of [
    [-6.2, -10.2],
    [6.2, -10.2],
    [-6.2, 10.2],
    [6.2, 10.2],
    [-11.2, -4.6],
    [11.2, -4.6],
    [-11.2, 4.6],
    [11.2, 4.6],
    [-20.8, 0.0],
    [20.8, 0.0],
    [0.0, -21.2],
    [0.0, 21.0],
  ] as const) {
    emitParkLamp(f, trimBuf, lu, lw);
  }

  return true;
}

/**
 * Lightweight mid/far LOD silhouette preserving the iconic green-roofed octagonal central gazebo,
 * both west mini-kiosks, and the 4 lush green planter quadrants.
 */
export function emitParquePrincipalMid(
  anchor: TileBuilding,
  buf: FastLayerBuffer,
  gradedGrid?: DecodedHeightGrid,
  tileSizeM = 500
): boolean {
  const f = resolveParquePrincipalFrame(anchor, gradedGrid, tileSizeM);
  const y0 = f.floorY;

  // Central gazebo silhouette
  emitFastOctagonalDrum(buf, f, 0, 0, 4.18, 4.12, -1.0, 1.02, C_STONE_LIGHT, C_STONE_DARK, true, y0);
  emitFastOctagonalDrum(buf, f, 0, 0, 3.55, 3.55, 1.02, 4.18, C_WOOD_GOLD, C_WOOD_DARK, false, y0);
  emitFastOctagonalDrum(buf, f, 0, 0, 4.78, 1.18, 4.18, 6.20, C_ROOF_GREEN, C_ROOF_GREEN_ALT, false, y0);
  emitFastOctagonalDrum(buf, f, 0, 0, 1.56, 0.08, 6.80, 8.15, C_ROOF_GREEN, C_ROOF_GREEN_ALT, true, y0);

  // Two west-side green-roofed mini-kiosks
  for (const k of PARQUE_SIDE_KIOSKS) {
    const ky = f.sampleY(k.u, k.w);
    emitFastOctagonalDrum(buf, f, k.u, k.w, k.radius * 0.86, k.radius * 0.86, -0.8, 1.05, C_STONE_LIGHT, C_STONE_DARK, true, ky);
    emitFastOctagonalDrum(buf, f, k.u, k.w, k.radius * 1.18, 0.08, 2.40, 3.55, C_ROOF_GREEN, C_ROOF_GREEN_ALT, true, ky);
  }

  // Four raised green quadrant beds
  for (const [u0, u1, w0, w1] of [
    [-16.8, -8.8, -15.6, -9.2],
    [8.8, 16.8, -15.6, -9.2],
    [-16.8, -8.8, 9.2, 15.6],
    [8.8, 16.8, 9.2, 15.6],
  ] as const) {
    const py = f.sampleY((u0 + u1) * 0.5, (w0 + w1) * 0.5);
    emitFastBox(buf, f, u0, u1, -0.8, 0.54, w0, w1, C_STONE_LIGHT, C_GRASS_RICH, py);
  }

  return true;
}
