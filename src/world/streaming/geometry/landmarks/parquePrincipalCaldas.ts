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

// --- Palette calibrated from the 3 real Parque Principal de Caldas photos & Street View ---
const C_STONE_LIGHT: RGB = [0.76, 0.75, 0.72]; // concrete retaining planter walls, benches, curb
const C_PODIUM_WHITE: RGB = [0.87, 0.86, 0.83]; // white-painted octagonal central kiosk podium
const C_STONE_WARM: RGB = [0.81, 0.79, 0.74]; // coping lips, steps, bridge slab, pedestal slabs
const C_STONE_DARK: RGB = [0.56, 0.55, 0.53]; // shaded plinth bases, risers & boulders
const C_BOULDER_WARM: RGB = [0.64, 0.60, 0.52]; // river boulders inside the blue pool islands
const C_PLAZA_TILE: RGB = [0.79, 0.77, 0.73]; // raised east corner terrace decks

// Central kiosk terracotta-red scalloped roof & heritage red/timber structure (Photos 1, 2, 3)
const C_KIOSK_ROOF_RED: RGB = [0.64, 0.28, 0.22]; // sunlit terracotta-red scalloped shingle roof
const C_KIOSK_ROOF_RED_ALT: RGB = [0.54, 0.23, 0.18]; // alternating facet depth shading
const C_KIOSK_TRIM_RED: RGB = [0.46, 0.19, 0.15]; // scalloped diamond hanging valance edge
const C_BALUSTRADE_RED: RGB = [0.68, 0.17, 0.12]; // ornate red geometric lattice railing & lower columns
const C_COLLAR_YELLOW: RGB = [0.90, 0.74, 0.14]; // heritage yellow accent collar on columns (Photo 2)
const C_COLLAR_GREEN: RGB = [0.16, 0.48, 0.20]; // heritage green accent collar on columns (Photo 2)
const C_WOOD_GOLD: RGB = [0.68, 0.45, 0.22]; // warm amber timber trim
const C_WOOD_DARK: RGB = [0.28, 0.17, 0.10]; // dark varnished timber rafters, upper columns & corbels
const C_SOFFIT_WOOD: RGB = [0.42, 0.24, 0.14]; // warm exposed wooden underside ceiling (Photo 1)
const C_DECK_FLOOR: RGB = [0.58, 0.39, 0.22]; // warm wooden gazebo platform deck

// Cobalt-blue ceramic-tiled reflecting pool surrounding the central kiosk (Photos 1, 2, 3)
const C_POOL_BLUE_TILE: RGB = [0.24, 0.37, 0.69]; // cobalt ceramic basin floor tile
const C_POOL_BLUE_ALT: RGB = [0.20, 0.32, 0.62]; // subtle alternating mosaic tile tone
const C_POOL_BLUE_WALL: RGB = [0.18, 0.28, 0.56]; // shaded interior vertical ceramic wall
const C_POOL_WATER_TOP: RGB = [0.29, 0.45, 0.77]; // shallow sunlit reflecting water glaze

// West mini-kiosks keep their iconic dark forest-green roofs
const C_ROOF_GREEN: RGB = [0.16, 0.27, 0.18];
const C_ROOF_GREEN_ALT: RGB = [0.13, 0.23, 0.15];
const C_ROOF_TRIM_GREEN: RGB = [0.11, 0.19, 0.13];

// Vegetation & floral palettes derived from the 3 real photos
const C_IRON_BLACK: RGB = [0.10, 0.11, 0.12]; // wrought-iron scrolled fence & lamp posts
const C_GRASS_RICH: RGB = [0.22, 0.41, 0.17]; // lush green raised planter lawn beds
const C_GRASS_ALT: RGB = [0.27, 0.46, 0.20];
const C_SOIL_DARK: RGB = [0.24, 0.18, 0.12];
const C_PALM_BARK_DARK: RGB = [0.30, 0.23, 0.18]; // chunky Phoenix palm annular trunk (Photo 3)
const C_PALM_BARK_RING: RGB = [0.42, 0.35, 0.28]; // weathered grey-brown leaf-scar ridges
const C_DRACAENA_BARK: RGB = [0.44, 0.38, 0.31]; // smooth pale woody dracaena/yuca stems
const C_FROND_DARK: RGB = [0.18, 0.36, 0.14]; // olive-dark palm fronds & sword rosettes
const C_FROND_SUN: RGB = [0.30, 0.49, 0.18]; // sun-warmed upper palm fronds
const C_SHRUB_DARK: RGB = [0.16, 0.35, 0.14]; // glossy dark garden shrubs
const C_SHRUB_LIME: RGB = [0.54, 0.68, 0.18]; // bright chartreuse duranta bushes (Photos 2 & 3)
const C_SHRUB_LIME_SHADE: RGB = [0.40, 0.54, 0.14];
const C_CINTA_LEAF: RGB = [0.52, 0.62, 0.44]; // variegated pale-green groundcover (Photo 3 foreground)
const C_CINTA_VARIEGATED: RGB = [0.76, 0.80, 0.68]; // ivory-edged cinta blades

const C_GLASS_DARK: RGB = [0.11, 0.14, 0.17];
const C_BRONZE: RGB = [0.24, 0.20, 0.16];
const C_BRASS_GOLD: RGB = [0.84, 0.67, 0.24]; // gazebo finial spire, fence spear tips & shield gold
const C_FLAG_YELLOW: RGB = [0.92, 0.76, 0.14];
const C_FLAG_BLUE: RGB = [0.10, 0.24, 0.62];
const C_FLAG_RED: RGB = [0.78, 0.16, 0.18];
const C_LAMP_GLOW: RGB = [0.96, 0.92, 0.78];
const C_KIOSK_ACCENT: RGB = [0.78, 0.24, 0.18];
const C_FLOWER_RED: RGB = [0.82, 0.22, 0.20];
const C_FLOWER_YELLOW: RGB = [0.95, 0.80, 0.14];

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

/** Emits a generic N-sided tapered cylinder/drum (closed or open top) in the local frame. */
function emitPolygonDrum(
  buf: ArchLayerBuffer,
  f: ParqueFrame,
  cu: number,
  cw: number,
  segs: number,
  rBot: number,
  rTop: number,
  yBot: number,
  yTop: number,
  colA: RGB,
  colB: RGB,
  capTop: boolean,
  baseY: number,
  angleOffset = 0,
  capCol?: RGB
): void {
  const nUp: Vec3 = { x: 0, y: 1, z: 0 };
  const slopeY = (rBot - rTop) / Math.max(0.05, yTop - yBot);
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2 + angleOffset;
    const a1 = ((i + 1) / segs) * Math.PI * 2 + angleOffset;
    const am = (a0 + a1) * 0.5;
    const nLen = Math.hypot(Math.cos(am), slopeY, Math.sin(am)) || 1;
    const n = toWorldDir(f, Math.cos(am) / nLen, slopeY / nLen, Math.sin(am) / nLen);
    const col = i % 2 === 0 ? colA : colB;
    const b0 = toWorld(f, cu + Math.cos(a0) * rBot, yBot, cw + Math.sin(a0) * rBot, baseY);
    const b1 = toWorld(f, cu + Math.cos(a1) * rBot, yBot, cw + Math.sin(a1) * rBot, baseY);
    const t1 = toWorld(f, cu + Math.cos(a1) * rTop, yTop, cw + Math.sin(a1) * rTop, baseY);
    const t0 = toWorld(f, cu + Math.cos(a0) * rTop, yTop, cw + Math.sin(a0) * rTop, baseY);
    pushArchQuad(buf, b0, b1, t1, t0, n, 0, 0, 1, 1, col, 0.9, 1.0);
    if (capTop && rTop > 0.01) {
      pushArchTri(
        buf,
        toWorld(f, cu, yTop, cw, baseY),
        t1,
        t0,
        nUp,
        0.5, 0.5, 1, 0, 0, 0,
        capCol ?? colA
      );
    }
  }
}

/** Emits a scalloped diamond-edged hanging valance (`alero calado`) around all 8 sides of an octagonal eave. */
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
    const bandDrop = drop * 0.42;
    // Upper continuous scalloped fascia band (outer + subtle dark underside edge)
    pushArchQuad(
      buf,
      toWorld(f, u0, yTop - bandDrop, w0, baseY),
      toWorld(f, u1, yTop - bandDrop, w1, baseY),
      toWorld(f, u1, yTop, w1, baseY),
      toWorld(f, u0, yTop, w0, baseY),
      n, 0, 0, 1, 1, col, 0.9, 1.0
    );
    // Pointed diamond-tile scallops hanging cleanly around every side (Photos 1, 2, 3)
    for (let t = 0; t < tabsPerSide; t++) {
      const s0 = t / tabsPerSide;
      const s1 = (t + 1) / tabsPerSide;
      const sm = (s0 + s1) * 0.5;
      const tu0 = u0 + (u1 - u0) * (s0 + 0.04 / tabsPerSide);
      const tw0 = w0 + (w1 - w0) * (s0 + 0.04 / tabsPerSide);
      const tu1 = u0 + (u1 - u0) * (s1 - 0.04 / tabsPerSide);
      const tw1 = w0 + (w1 - w0) * (s1 - 0.04 / tabsPerSide);
      const tum = u0 + (u1 - u0) * sm;
      const twm = w0 + (w1 - w0) * sm;
      pushArchTri(
        buf,
        toWorld(f, tu0, yTop - bandDrop, tw0, baseY),
        toWorld(f, tum, yTop - drop, twm, baseY),
        toWorld(f, tu1, yTop - bandDrop, tw1, baseY),
        n, 0, 0, 0.5, 1, 1, 0, col
      );
      // Reverse face so looking up from inside the kiosk shows clean scalloped eaves too
      const nIn = toWorldDir(f, -Math.cos(am), 0, -Math.sin(am));
      pushArchTri(
        buf,
        toWorld(f, tu1, yTop - bandDrop, tw1, baseY),
        toWorld(f, tum, yTop - drop, twm, baseY),
        toWorld(f, tu0, yTop - bandDrop, tw0, baseY),
        nIn, 0, 0, 0.5, 1, 1, 0, C_WOOD_DARK
      );
    }
  }
}

/** Emits the warm exposed radial timber ceiling underside and rafters of the central gazebo (Photo 1). */
function emitOctagonalTimberSoffit(
  buf: ArchLayerBuffer,
  f: ParqueFrame,
  cu: number,
  cw: number,
  rOuter: number,
  rInner: number,
  yOuter: number,
  yInner: number,
  plankCol: RGB,
  rafterCol: RGB,
  baseY: number
): void {
  const segs = 8;
  const nDown: Vec3 = { x: 0, y: -1, z: 0 };
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2 + Math.PI / segs;
    const a1 = ((i + 1) / segs) * Math.PI * 2 + Math.PI / segs;
    const cos0 = Math.cos(a0), sin0 = Math.sin(a0);
    const cos1 = Math.cos(a1), sin1 = Math.sin(a1);
    pushArchQuad(
      buf,
      toWorld(f, cu + cos0 * rOuter, yOuter, cw + sin0 * rOuter, baseY),
      toWorld(f, cu + cos1 * rOuter, yOuter, cw + sin1 * rOuter, baseY),
      toWorld(f, cu + cos1 * rInner, yInner, cw + sin1 * rInner, baseY),
      toWorld(f, cu + cos0 * rInner, yInner, cw + sin0 * rInner, baseY),
      nDown, 0, 0, 1, 1, plankCol, 0.85, 0.94
    );

    // Thick dark radial timber hip rafter beam along each corner angle
    const tx = -sin0 * 0.085;
    const tz = cos0 * 0.085;
    pushArchQuad(
      buf,
      toWorld(f, cu + cos0 * (rOuter - 0.14) - tx, yOuter - 0.06, cw + sin0 * (rOuter - 0.14) - tz, baseY),
      toWorld(f, cu + cos0 * (rOuter - 0.14) + tx, yOuter - 0.06, cw + sin0 * (rOuter - 0.14) + tz, baseY),
      toWorld(f, cu + cos0 * (rInner - 0.04) + tx, yInner - 0.08, cw + sin0 * (rInner - 0.04) + tz, baseY),
      toWorld(f, cu + cos0 * (rInner - 0.04) - tx, yInner - 0.08, cw + sin0 * (rInner - 0.04) - tz, baseY),
      nDown, 0, 0, 1, 1, rafterCol, 0.82, 0.90
    );
  }
}

/** Emits a bulbous scalloped terracotta dome cupola + brass finial cross spire (Photos 1, 2, 3). */
function emitTerracottaDomeCupola(
  trimBuf: ArchLayerBuffer,
  _roofBuf: FastLayerBuffer,
  f: ParqueFrame,
  baseY: number,
  domeBaseY: number
): void {
  const segs = 12;
  // Base scalloped rim skirt seated flush on the hipped roof peak
  emitOctagonalDrum(trimBuf, f, 0, 0, 1.38, 1.34, domeBaseY - 0.14, domeBaseY + 0.08, C_KIOSK_TRIM_RED, C_KIOSK_ROOF_RED_ALT, false, baseY);

  // Bulbous 4-tier rounded dome silhouette matching all 3 real Caldas photos (no overlapping inner drum)
  const tiers: ReadonlyArray<{ r0: number; r1: number; y0: number; y1: number }> = [
    { r0: 1.34, r1: 1.24, y0: domeBaseY + 0.04, y1: domeBaseY + 0.44 },
    { r0: 1.24, r1: 1.00, y0: domeBaseY + 0.44, y1: domeBaseY + 0.84 },
    { r0: 1.00, r1: 0.56, y0: domeBaseY + 0.84, y1: domeBaseY + 1.18 },
    { r0: 0.56, r1: 0.12, y0: domeBaseY + 1.18, y1: domeBaseY + 1.38 },
  ];
  for (let t = 0; t < tiers.length; t++) {
    const tr = tiers[t];
    emitPolygonDrum(
      trimBuf,
      f,
      0,
      0,
      segs,
      tr.r0,
      tr.r1,
      tr.y0,
      tr.y1,
      t % 2 === 0 ? C_KIOSK_ROOF_RED : C_KIOSK_ROOF_RED_ALT,
      t % 2 === 0 ? C_KIOSK_ROOF_RED_ALT : C_KIOSK_ROOF_RED,
      t === tiers.length - 1,
      baseY,
      t * (Math.PI / segs)
    );
  }

  // Ornamental stone/brass pedestal neck, golden finial orb & delicate cross/weathervane spire
  const spireBot = domeBaseY + 1.36;
  emitPolygonDrum(trimBuf, f, 0, 0, 8, 0.22, 0.14, spireBot, spireBot + 0.22, C_STONE_WARM, C_STONE_LIGHT, true, baseY);
  emitBox(trimBuf, f, -0.10, 0.10, spireBot + 0.22, spireBot + 0.42, -0.10, 0.10, C_BRASS_GOLD, { baseY });
  emitBox(trimBuf, f, -0.032, 0.032, spireBot + 0.42, spireBot + 1.22, -0.032, 0.032, C_BRASS_GOLD, { baseY });
  // Crossbar weathervane arms visible against the blue sky in Photos 1, 2, 3
  emitBox(trimBuf, f, -0.28, 0.28, spireBot + 0.78, spireBot + 0.84, -0.025, 0.025, C_BRASS_GOLD, { baseY });
  emitBox(trimBuf, f, -0.025, 0.025, spireBot + 0.78, spireBot + 0.84, -0.24, 0.24, C_BRASS_GOLD, { baseY });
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
  baseY: number,
  goldTips = false
): void {
  const du = u1 - u0;
  const dw = w1 - w0;
  const len = Math.hypot(du, dw);
  if (len < 0.25) return;
  const tu = du / len;
  const tw = dw / len;
  const thick = 0.036;
  const postStep = Math.max(2, Math.round(len / 0.34));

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
  emitSegmentRail(yBot + 0.14, 0.045);
  emitSegmentRail(yBot + height * 0.62, 0.036); // mid decorative scroll bar (Photo 2)
  emitSegmentRail(yBot + height - 0.06, 0.052);

  for (let i = 0; i <= postStep; i++) {
    const t = i / postStep;
    const pu = u0 + du * t;
    const pw = w0 + dw * t;
    const isEnd = i === 0 || i === postStep;
    const r = isEnd ? 0.040 : 0.018;
    emitBox(buf, f, pu - r, pu + r, yBot, yBot + height + (isEnd ? 0.06 : 0.08), pw - r, pw + r, col, { baseY });
    // Delicate golden spear-finial tips visible along the black pool fence in Photo 2
    if (goldTips && !isEnd) {
      emitBox(buf, f, pu - 0.022, pu + 0.022, yBot + height + 0.08, yBot + height + 0.16, pw - 0.022, pw + 0.022, C_BRASS_GOLD, { baseY });
    }
  }
}

/**
 * Emits the iconic ornate terracotta-red geometric lattice balustrade railing (`baranda geométrica`)
 * seen around the central kiosk platform in Photos 2 & 3: top/bottom rails + posts + floating square frames.
 */
function emitGeometricBalustrade(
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
  if (len < 0.35) return;
  const tu = du / len;
  const tw = dw / len;
  const thick = 0.042;
  const nu = -tw * thick;
  const nw = tu * thick;
  const n1 = toWorldDir(f, -tw, 0, tu);
  const n2 = toWorldDir(f, tw, 0, -tu);
  const nUp: Vec3 = { x: 0, y: 1, z: 0 };

  const emitBar = (s0: number, s1: number, ya: number, yb: number): void => {
    const au = u0 + du * s0;
    const aw = w0 + dw * s0;
    const bu = u0 + du * s1;
    const bw = w0 + dw * s1;
    pushArchQuad(
      buf,
      toWorld(f, au + nu, ya, aw + nw, baseY),
      toWorld(f, bu + nu, ya, bw + nw, baseY),
      toWorld(f, bu + nu, yb, bw + nw, baseY),
      toWorld(f, au + nu, yb, aw + nw, baseY),
      n1, 0, 0, 1, 1, col
    );
    pushArchQuad(
      buf,
      toWorld(f, bu - nu, ya, bw - nw, baseY),
      toWorld(f, au - nu, ya, aw - nw, baseY),
      toWorld(f, au - nu, yb, aw - nw, baseY),
      toWorld(f, bu - nu, yb, bw - nw, baseY),
      n2, 0, 0, 1, 1, col
    );
    pushArchQuad(
      buf,
      toWorld(f, au + nu, yb, aw + nw, baseY),
      toWorld(f, bu + nu, yb, bw + nw, baseY),
      toWorld(f, bu - nu, yb, bw - nw, baseY),
      toWorld(f, au - nu, yb, aw - nw, baseY),
      nUp, 0, 0, 1, 1, col
    );
  };

  // Bottom, middle-top, and heavy top handrail
  emitBar(0, 1, yBot + 0.04, yBot + 0.11);
  emitBar(0, 1, yBot + height - 0.16, yBot + height - 0.10);
  emitBar(0, 1, yBot + height - 0.05, yBot + height + 0.03);

  // Subdivide bay into 3 geometric square-in-rectangle lattice panels (Photo 2)
  const panels = 3;
  for (let p = 0; p < panels; p++) {
    const sA = p / panels;
    const sB = (p + 1) / panels;
    const sMid0 = sA + (sB - sA) * 0.24;
    const sMid1 = sA + (sB - sA) * 0.76;
    // Vertical bay divider posts
    const pvU = u0 + du * sA;
    const pvW = w0 + dw * sA;
    emitBox(buf, f, pvU - 0.045, pvU + 0.045, yBot, yBot + height, pvW - 0.045, pvW + 0.045, col, { baseY });
    // Inner floating square frame inside each panel
    emitBar(sMid0, sMid1, yBot + 0.26, yBot + 0.315);
    emitBar(sMid0, sMid1, yBot + 0.64, yBot + 0.695);
    const lU = u0 + du * sMid0;
    const lW = w0 + dw * sMid0;
    const rU = u0 + du * sMid1;
    const rW = w0 + dw * sMid1;
    emitBox(buf, f, lU - 0.032, lU + 0.032, yBot + 0.26, yBot + 0.70, lW - 0.032, lW + 0.032, col, { baseY });
    emitBox(buf, f, rU - 0.032, rU + 0.032, yBot + 0.26, yBot + 0.70, rW - 0.032, rW + 0.032, col, { baseY });
  }
}

/**
 * Emits a lush multi-lobed ornamental park shrub (no boxy cubes):
 * - 'dark': glossy deep-green garden shrub
 * - 'lime': bright chartreuse/yellow-green duranta round (Photos 2 & 3)
 * - 'yellow_flower': dark green bush dotted with golden-yellow blossoms (Photo 3)
 * - 'red_flower': dark green bush with crimson blossoms
 */
function emitOrnamentalShrub(
  buf: ArchLayerBuffer,
  f: ParqueFrame,
  cu: number,
  cw: number,
  radius: number,
  height: number,
  variant: 'dark' | 'lime' | 'yellow_flower' | 'red_flower',
  baseY: number
): void {
  const mainCol = variant === 'lime' ? C_SHRUB_LIME : C_SHRUB_DARK;
  const shadeCol = variant === 'lime' ? C_SHRUB_LIME_SHADE : C_GRASS_RICH;
  // Base rounded dome lobe
  emitPolygonDrum(buf, f, cu, cw, 7, radius * 0.80, radius, 0.0, height * 0.48, shadeCol, mainCol, false, baseY);
  emitPolygonDrum(buf, f, cu, cw, 7, radius, radius * 0.56, height * 0.48, height * 0.90, mainCol, shadeCol, true, baseY, 0.42);
  // Side overlapping organic sub-lobes for soft botanical silhouette
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + cu * 0.7;
    const ox = cu + Math.cos(a) * radius * 0.44;
    const oz = cw + Math.sin(a) * radius * 0.44;
    const sr = radius * 0.54;
    const sh = height * (0.68 + (i % 2) * 0.14);
    emitPolygonDrum(buf, f, ox, oz, 6, sr * 0.85, sr, 0.0, sh * 0.55, shadeCol, mainCol, false, baseY, a);
    emitPolygonDrum(buf, f, ox, oz, 6, sr, sr * 0.42, sh * 0.55, sh, mainCol, shadeCol, true, baseY, a + 0.5);
  }
  if (variant === 'yellow_flower' || variant === 'red_flower') {
    const flCol = variant === 'yellow_flower' ? C_FLOWER_YELLOW : C_FLOWER_RED;
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + cw * 0.5;
      const dist = radius * (i % 2 === 0 ? 0.62 : 0.34);
      const fu = cu + Math.cos(a) * dist;
      const fw = cw + Math.sin(a) * dist;
      const fy = height * (i % 2 === 0 ? 0.68 : 0.88);
      emitBox(buf, f, fu - 0.11, fu + 0.11, fy - 0.06, fy + 0.11, fw - 0.11, fw + 0.11, flCol, { baseY });
    }
  }
}

/**
 * Emits a spiky variegated white-green `cinta` / `liriope` groundcover tuft (Photo 3 foreground).
 */
function emitVariegatedCintaClump(
  buf: ArchLayerBuffer,
  f: ParqueFrame,
  cu: number,
  cw: number,
  scale: number,
  baseY: number
): void {
  const blades = 8;
  for (let i = 0; i < blades; i++) {
    const a = (i / blades) * Math.PI * 2 + (cu + cw) * 0.35;
    const dx = Math.cos(a);
    const dz = Math.sin(a);
    const sx = -dz * 0.055 * scale;
    const sz = dx * 0.055 * scale;
    const reach = (0.48 + (i % 2) * 0.18) * scale;
    const tipY = (0.28 + (i % 3) * 0.08) * scale;
    const col = i % 2 === 0 ? C_CINTA_VARIEGATED : C_CINTA_LEAF;
    const n = toWorldDir(f, dx * 0.4, 0.9, dz * 0.4);
    const pL = toWorld(f, cu - sx, 0.02, cw - sz, baseY);
    const pR = toWorld(f, cu + sx, 0.02, cw + sz, baseY);
    const pT = toWorld(f, cu + dx * reach, tipY, cw + dz * reach, baseY);
    pushArchTri(buf, pL, pR, pT, n, 0, 0, 1, 0, 0.5, 1, col);
    pushArchTri(buf, pR, pL, pT, toWorldDir(f, -dx * 0.4, -0.8, -dz * 0.4), 0, 0, 1, 0, 0.5, 1, col);
  }
}

/**
 * Emits a signature chunky annular-ringed **Palma Fenix / Dátil** (Phoenix canariensis),
 * directly inspired by the huge foreground ringed trunk & dense arching frond starburst in Photos 1 & 3.
 */
function emitPhoenixPalm(
  wallsBuf: ArchLayerBuffer,
  trimBuf: ArchLayerBuffer,
  f: ParqueFrame,
  cu: number,
  cw: number,
  height: number,
  rotOffset: number
): void {
  const baseY = f.sampleY(cu, cw);
  const segs = 12;
  const rBase = 0.40;
  // Thick straight-to-slightly-bowed annular-ringed trunk (clean horizontal palm rings, zero twist!)
  for (let i = 0; i < segs; i++) {
    const t0 = i / segs;
    const t1 = (i + 1) / segs;
    const y0 = height * t0;
    const y1 = height * t1;
    const ringSwell0 = i === 0 ? 1.18 : i % 2 === 0 ? 1.04 : 0.95;
    const ringSwell1 = i % 2 === 0 ? 0.96 : 1.05;
    const taper0 = 1 - 0.16 * t0;
    const taper1 = 1 - 0.16 * t1;
    const ringCol = i % 2 === 0 ? C_PALM_BARK_DARK : C_PALM_BARK_RING;
    emitPolygonDrum(
      wallsBuf,
      f,
      cu,
      cw,
      8,
      rBase * ringSwell0 * taper0,
      rBase * ringSwell1 * taper1,
      y0,
      y1,
      ringCol,
      ringCol,
      false,
      baseY,
      rotOffset
    );
  }

  // Dense arching starburst of 18 stout pinnate fronds (3 layered tiers)
  const crownY = height - 0.10;
  const frondCount = 18;
  for (let k = 0; k < frondCount; k++) {
    const tier = k < 6 ? 0 : k < 12 ? 1 : 2;
    const az = rotOffset + (k / frondCount) * Math.PI * 2 + tier * 0.22;
    const dx = Math.cos(az);
    const dz = Math.sin(az);
    const sx = -dz;
    const sz = dx;
    const fLen = tier === 0 ? 3.25 : tier === 1 ? 3.85 : 3.45;
    const lift = tier === 0 ? 2.15 : tier === 1 ? 0.95 : -0.15;
    const droop = tier === 0 ? 1.25 : tier === 1 ? 2.15 : 2.85;
    const col = tier === 0 ? C_FROND_SUN : tier === 1 ? C_FROND_DARK : C_GRASS_RICH;
    const halfW = tier === 1 ? 0.38 : 0.32;

    const fSegs = 4;
    for (let s = 0; s < fSegs; s++) {
      const s0 = s / fSegs;
      const s1 = (s + 1) / fSegs;
      const w0 = halfW * (0.42 + 0.58 * Math.sin(s0 * Math.PI * 0.92 + 0.2));
      const w1 = halfW * (0.42 + 0.58 * Math.sin(s1 * Math.PI * 0.92 + 0.2));
      const d0 = fLen * s0;
      const d1 = fLen * s1;
      const py0 = crownY + lift * s0 - droop * s0 * s0;
      const py1 = crownY + lift * s1 - droop * s1 * s1;
      const nUp = toWorldDir(f, dx * 0.18, 0.96, dz * 0.18);
      const nDn = toWorldDir(f, -dx * 0.18, -0.96, -dz * 0.18);
      const aL = toWorld(f, cu + dx * d0 - sx * w0, py0, cw + dz * d0 - sz * w0, baseY);
      const aR = toWorld(f, cu + dx * d0 + sx * w0, py0, cw + dz * d0 + sz * w0, baseY);
      const bR = toWorld(f, cu + dx * d1 + sx * w1, py1, cw + dz * d1 + sz * w1, baseY);
      const bL = toWorld(f, cu + dx * d1 - sx * w1, py1, cw + dz * d1 - sz * w1, baseY);
      pushArchQuad(trimBuf, aL, aR, bR, bL, nUp, 0, 0, 1, 1, col);
      pushArchQuad(trimBuf, bL, bR, aR, aL, nDn, 0, 0, 1, 1, C_FROND_DARK);
    }
  }
}

/**
 * Emits a multi-head **Yuca / Dracaena** palm-lily (forking pale bare woody stems topped
 * with dense spiky radial leaf rosettes — clearly visible in Photo 1 left & Photo 3 right!).
 */
function emitDracaenaYuca(
  wallsBuf: ArchLayerBuffer,
  trimBuf: ArchLayerBuffer,
  f: ParqueFrame,
  cu: number,
  cw: number,
  height: number,
  rotOffset: number
): void {
  const baseY = f.sampleY(cu, cw);
  const headCount = 3;
  for (let h = 0; h < headCount; h++) {
    const a = rotOffset + (h / headCount) * Math.PI * 2;
    const dx = Math.cos(a);
    const dz = Math.sin(a);
    const stemH = height * (h === 0 ? 1.0 : h === 1 ? 0.80 : 0.66);
    const splay = h === 0 ? 0.25 : 0.72;
    const r0 = 0.14;
    const r1 = 0.085;
    // Lower vertical trunk segment + upper angled stem
    const midU = cu + dx * splay * 0.35;
    const midW = cw + dz * splay * 0.35;
    const topU = cu + dx * splay;
    const topW = cw + dz * splay;
    emitPolygonDrum(wallsBuf, f, cu, cw, 6, r0, r0 * 0.84, 0, stemH * 0.45, C_DRACAENA_BARK, C_PALM_BARK_RING, false, baseY, a);
    emitPolygonDrum(wallsBuf, f, midU, midW, 6, r0 * 0.82, r1, stemH * 0.45, stemH, C_DRACAENA_BARK, C_PALM_BARK_RING, true, baseY, a + 0.3);

    // Dense spiky radial sword-leaf rosette at stem top
    const blades = 12;
    for (let b = 0; b < blades; b++) {
      const ba = a + (b / blades) * Math.PI * 2;
      const bdx = Math.cos(ba);
      const bdz = Math.sin(ba);
      const sx = -bdz * 0.085;
      const sz = bdx * 0.085;
      const tierLift = b % 3 === 0 ? 0.72 : b % 3 === 1 ? 0.32 : -0.14;
      const reach = b % 3 === 0 ? 0.92 : 1.12;
      const col = b % 2 === 0 ? C_FROND_DARK : C_FROND_SUN;
      const pL = toWorld(f, topU - sx, stemH, topW - sz, baseY);
      const pR = toWorld(f, topU + sx, stemH, topW + sz, baseY);
      const pT = toWorld(f, topU + bdx * reach, stemH + tierLift, topW + bdz * reach, baseY);
      pushArchTri(trimBuf, pL, pR, pT, toWorldDir(f, bdx * 0.3, 0.9, bdz * 0.3), 0, 0, 1, 0, 0.5, 1, col);
      pushArchTri(trimBuf, pR, pL, pT, toWorldDir(f, -bdx * 0.3, -0.8, -bdz * 0.3), 0, 0, 1, 0, 0.5, 1, C_FROND_DARK);
    }
  }
}

/**
 * Hero centerpiece: El Quiosco Central del Parque Principal de Caldas (`1305538499`),
 * faithfully remodeled from the 3 real park photos:
 * - Iconic cobalt-blue ceramic-tiled circular reflecting pool (`espejo de agua azul`)
 * - 3 blue-tiled boulder/shrub planter islands inside the pool
 * - Black wrought-iron scrolled perimeter fence with delicate golden spear-finial tips
 * - White-painted octagonal podium with North/South access bridges over the pool
 * - Heritage red lower columns with yellow/green collar bands & dark upper brackets
 * - Ornate terracotta-red geometric square-lattice balustrade railing
 * - Terracotta-red scalloped hipped roof with warm exposed radial timber rafters underside
 * - Bulbous scalloped terracotta dome cupola with ornate brass cross/weathervane spire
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
  const buryRel = Math.min(-0.95, minCornerY - baseY - 0.6);

  const podiumTop = 1.06;
  const colBot = podiumTop;
  const colTop = 4.18;

  // 1) Cobalt-blue ceramic-tiled circular reflecting pool (`espejo de agua azul`)
  const poolSegs = 16;
  const poolInnerR = 4.22;
  const poolOuterR = 7.22;
  const wallOuterR = 7.50;
  const curbTopY = 0.54;
  const waterY = 0.24;
  const floorTileY = 0.14;
  const nUp: Vec3 = { x: 0, y: 1, z: 0 };

  for (let i = 0; i < poolSegs; i++) {
    const a0 = (i / poolSegs) * Math.PI * 2 + Math.PI / poolSegs;
    const a1 = ((i + 1) / poolSegs) * Math.PI * 2 + Math.PI / poolSegs;
    const am = (a0 + a1) * 0.5;
    const cos0 = Math.cos(a0), sin0 = Math.sin(a0);
    const cos1 = Math.cos(a1), sin1 = Math.sin(a1);
    const nOut = toWorldDir(f, Math.cos(am), 0, Math.sin(am));
    const nIn = toWorldDir(f, -Math.cos(am), 0, -Math.sin(am));

    // Check if angle overlaps South (+w, pi/2) or North (-w, -pi/2) pedestrian entrance bridge
    const sinM = Math.sin(am);
    const isBridgeOpening = Math.abs(sinM) > 0.94;

    // Sample downhill terrain so outer concrete basin wall seats cleanly on Caldas slope
    const localBury = Math.min(
      -0.75,
      Math.min(f.sampleY(cos0 * wallOuterR, sin0 * wallOuterR), f.sampleY(cos1 * wallOuterR, sin1 * wallOuterR)) - baseY - 0.40
    );

    // Outer light-concrete retaining wall
    pushArchQuad(
      wallsBuf,
      toWorld(f, cos0 * wallOuterR, localBury, sin0 * wallOuterR, baseY),
      toWorld(f, cos1 * wallOuterR, localBury, sin1 * wallOuterR, baseY),
      toWorld(f, cos1 * wallOuterR, curbTopY - 0.10, sin1 * wallOuterR, baseY),
      toWorld(f, cos0 * wallOuterR, curbTopY - 0.10, sin0 * wallOuterR, baseY),
      nOut, 0, 0, 1, 1, C_STONE_LIGHT
    );
    // Raised concrete coping rim around pool edge
    pushArchQuad(
      trimBuf,
      toWorld(f, cos0 * (wallOuterR + 0.04), curbTopY - 0.10, sin0 * (wallOuterR + 0.04), baseY),
      toWorld(f, cos1 * (wallOuterR + 0.04), curbTopY - 0.10, sin1 * (wallOuterR + 0.04), baseY),
      toWorld(f, cos1 * (wallOuterR + 0.04), curbTopY, sin1 * (wallOuterR + 0.04), baseY),
      toWorld(f, cos0 * (wallOuterR + 0.04), curbTopY, sin0 * (wallOuterR + 0.04), baseY),
      nOut, 0, 0, 1, 1, C_STONE_WARM
    );
    pushArchQuad(
      trimBuf,
      toWorld(f, cos0 * (wallOuterR + 0.04), curbTopY, sin0 * (wallOuterR + 0.04), baseY),
      toWorld(f, cos1 * (wallOuterR + 0.04), curbTopY, sin1 * (wallOuterR + 0.04), baseY),
      toWorld(f, cos1 * (poolOuterR - 0.04), curbTopY, sin1 * (poolOuterR - 0.04), baseY),
      toWorld(f, cos0 * (poolOuterR - 0.04), curbTopY, sin0 * (poolOuterR - 0.04), baseY),
      nUp, 0, 0, 1, 1, C_STONE_WARM
    );
    // Cobalt-blue ceramic interior wall of pool basin
    pushArchQuad(
      wallsBuf,
      toWorld(f, cos1 * poolOuterR, floorTileY, sin1 * poolOuterR, baseY),
      toWorld(f, cos0 * poolOuterR, floorTileY, sin0 * poolOuterR, baseY),
      toWorld(f, cos0 * poolOuterR, curbTopY - 0.08, sin0 * poolOuterR, baseY),
      toWorld(f, cos1 * poolOuterR, curbTopY - 0.08, sin1 * poolOuterR, baseY),
      nIn, 0, 0, 1, 1, C_POOL_BLUE_WALL
    );
    // Bright cobalt-blue tiled basin floor + shallow sunlit water surface layer
    pushArchQuad(
      wallsBuf,
      toWorld(f, cos0 * poolOuterR, floorTileY, sin0 * poolOuterR, baseY),
      toWorld(f, cos1 * poolOuterR, floorTileY, sin1 * poolOuterR, baseY),
      toWorld(f, cos1 * poolInnerR, floorTileY, sin1 * poolInnerR, baseY),
      toWorld(f, cos0 * poolInnerR, floorTileY, sin0 * poolInnerR, baseY),
      nUp, 0, 0, 1, 1, i % 2 === 0 ? C_POOL_BLUE_TILE : C_POOL_BLUE_ALT, 0.94, 1.0, STYLE_STUCCO
    );
    pushArchQuad(
      trimBuf,
      toWorld(f, cos0 * (poolOuterR - 0.04), waterY, sin0 * (poolOuterR - 0.04), baseY),
      toWorld(f, cos1 * (poolOuterR - 0.04), waterY, sin1 * (poolOuterR - 0.04), baseY),
      toWorld(f, cos1 * (poolInnerR + 0.02), waterY, sin1 * (poolInnerR + 0.02), baseY),
      toWorld(f, cos0 * (poolInnerR + 0.02), waterY, sin0 * (poolInnerR + 0.02), baseY),
      nUp, 0, 0, 1, 1, C_POOL_WATER_TOP, 0.88, 0.96
    );

    // Curved black wrought-iron scrolled perimeter fence with gold spear tips (Photo 2)
    if (!isBridgeOpening) {
      const fR = wallOuterR - 0.14;
      emitFenceRun(trimBuf, f, cos0 * fR, sin0 * fR, cos1 * fR, sin1 * fR, curbTopY, 0.92, C_IRON_BLACK, baseY, true);
    }
  }

  // 3 raised cobalt-blue tiled planter islands inside the blue basin (Photos 1, 2, 3)
  const islands: ReadonlyArray<{ u: number; w: number; r: number; kind: 'yellow_flower' | 'lime' | 'red_flower' }> = [
    { u: -4.15, w: 3.95, r: 0.96, kind: 'yellow_flower' }, // foreground left island in Photos 1 & 2
    { u: 4.35, w: 3.65, r: 0.92, kind: 'lime' }, // right side island in Photo 2
    { u: -4.05, w: -3.95, r: 0.94, kind: 'red_flower' }, // rear island in Photo 1
  ];
  for (const isl of islands) {
    emitPolygonDrum(wallsBuf, f, isl.u, isl.w, 10, isl.r, isl.r, floorTileY, curbTopY + 0.02, C_POOL_BLUE_TILE, C_POOL_BLUE_ALT, false, baseY);
    emitPolygonDrum(trimBuf, f, isl.u, isl.w, 10, isl.r + 0.05, isl.r + 0.05, curbTopY, curbTopY + 0.08, C_STONE_WARM, C_STONE_LIGHT, true, baseY);
    // Textured river boulders inside the island
    emitPolygonDrum(trimBuf, f, isl.u - 0.24, isl.w + 0.18, 6, 0.42, 0.24, curbTopY + 0.06, curbTopY + 0.56, C_BOULDER_WARM, C_STONE_DARK, true, baseY, 0.4);
    emitPolygonDrum(trimBuf, f, isl.u + 0.28, isl.w - 0.16, 6, 0.36, 0.18, curbTopY + 0.06, curbTopY + 0.44, C_STONE_DARK, C_BOULDER_WARM, true, baseY, 1.1);
    // Ornamental flowering shrub rising from each basin island
    emitOrnamentalShrub(trimBuf, f, isl.u, isl.w, 0.68, 0.88, isl.kind, baseY + curbTopY + 0.10);
  }

  // 2) Elevated white-painted octagonal podium base + blue ceramic skirt + coping lip + wood deck
  emitOctagonalDrum(wallsBuf, f, 0, 0, 4.34, 4.34, buryRel, curbTopY - 0.02, C_POOL_BLUE_TILE, C_POOL_BLUE_ALT, false, baseY);
  emitOctagonalDrum(wallsBuf, f, 0, 0, 4.22, 4.18, curbTopY - 0.04, podiumTop - 0.14, C_PODIUM_WHITE, C_STONE_LIGHT, false, baseY);
  emitOctagonalDrum(trimBuf, f, 0, 0, 4.32, 4.28, podiumTop - 0.14, podiumTop + 0.02, C_STONE_WARM, C_PODIUM_WHITE, true, baseY);
  emitOctagonalDrum(trimBuf, f, 0, 0, 3.92, 3.92, podiumTop + 0.02, podiumTop + 0.06, C_DECK_FLOOR, C_WOOD_GOLD, true, baseY);

  // Pedestrian access bridge & stone steps across the blue pool on South (+w) and North (-w)
  for (const sgn of [1, -1] as const) {
    // Concrete bridge deck spanning the water channel
    emitBox(trimBuf, f, -1.30, 1.30, 0.38, 0.56, Math.min(sgn * 4.16, sgn * 7.62), Math.max(sgn * 4.16, sgn * 7.62), C_STONE_WARM, { baseY });
    for (const side of [-1, 1] as const) {
      emitBox(trimBuf, f, side * 1.24, side * 1.44, 0.36, 0.72, Math.min(sgn * 4.16, sgn * 7.62), Math.max(sgn * 4.16, sgn * 7.62), C_STONE_LIGHT, { baseY });
    }
    // Steps rising from the bridge onto the octagonal gazebo deck
    for (let st = 0; st < 3; st++) {
      const syTop = podiumTop - st * 0.22;
      const wStart = sgn * (3.92 + st * 0.34);
      const wEnd = sgn * (4.30 + st * 0.34);
      emitBox(trimBuf, f, -1.18, 1.18, 0.40, syTop, Math.min(wStart, wEnd), Math.max(wStart, wEnd), C_STONE_WARM, { baseY });
    }
  }

  // 3) 8 heritage timber columns with painted red lower shafts + yellow/green collars (Photo 2)
  const segs = 8;
  const colR = 3.55;
  const vertU: number[] = [];
  const vertW: number[] = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2 + Math.PI / segs;
    const cu = Math.cos(a) * colR;
    const cw = Math.sin(a) * colR;
    vertU.push(cu);
    vertW.push(cw);
    // Stone base plinth
    emitBox(trimBuf, f, cu - 0.16, cu + 0.16, colBot, colBot + 0.16, cw - 0.16, cw + 0.16, C_STONE_WARM, { baseY });
    // Painted terracotta-red lower column section (matching Photo 2)
    emitBox(trimBuf, f, cu - 0.105, cu + 0.105, colBot + 0.16, colBot + 1.56, cw - 0.105, cw + 0.105, C_BALUSTRADE_RED, { baseY });
    // Crisp heritage yellow & emerald-green collar accent bands (Photo 2)
    emitBox(trimBuf, f, cu - 0.115, cu + 0.115, colBot + 1.56, colBot + 1.72, cw - 0.115, cw + 0.115, C_COLLAR_YELLOW, { baseY });
    emitBox(trimBuf, f, cu - 0.115, cu + 0.115, colBot + 1.72, colBot + 1.88, cw - 0.115, cw + 0.115, C_COLLAR_GREEN, { baseY });
    // Dark varnished upper wood shaft + decorative flared capital brackets
    emitBox(trimBuf, f, cu - 0.10, cu + 0.10, colBot + 1.88, colTop - 0.34, cw - 0.10, cw + 0.10, C_WOOD_DARK, { baseY });
    // Subtle flared bracket capital tucked cleanly beneath the roof architrave & soffit
    emitBox(trimBuf, f, cu - 0.19, cu + 0.19, colTop - 0.30, colTop, cw - 0.19, cw + 0.19, C_WOOD_DARK, { baseY });
    const dx = Math.cos(a);
    const dz = Math.sin(a);
    emitBox(trimBuf, f, cu + dx * 0.10 - 0.06, cu + dx * 0.34 + 0.06, colTop - 0.22, colTop - 0.02, cw + dz * 0.10 - 0.06, cw + dz * 0.34 + 0.06, C_WOOD_DARK, { baseY });
  }

  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % segs;
    const u0 = vertU[i], w0 = vertW[i];
    const u1 = vertU[j], w1 = vertW[j];
    const isStairOpening = i === 1 || i === 5; // South (+w) and North (-w) stair entrances
    if (!isStairOpening) {
      // Iconic terracotta-red geometric lattice balustrade railing (Photos 2 & 3)
      emitGeometricBalustrade(trimBuf, f, u0, w0, u1, w1, colBot + 0.06, 0.96, C_BALUSTRADE_RED, baseY);
    }
    // Upper dark timber architrave ring beam connecting all 8 column capitals
    emitBox(trimBuf, f, Math.min(u0, u1) - 0.10, Math.max(u0, u1) + 0.10, colTop - 0.04, colTop + 0.20, Math.min(w0, w1) - 0.10, Math.max(w0, w1) + 0.10, C_WOOD_DARK, { baseY, top: false });
  }

  // 4) Iconic terracotta-red scalloped octagonal hipped roof + warm radial timber underside
  const eaveR = 4.92;
  const eaveY = colTop + 0.02;
  const collarR = 1.24;
  const collarY = colTop + 1.98;
  emitFastOctagonalDrum(roofBuf, f, 0, 0, eaveR, collarR, eaveY, collarY, C_KIOSK_ROOF_RED, C_KIOSK_ROOF_RED_ALT, false, baseY);
  emitOctagonalTimberSoffit(trimBuf, f, 0, 0, eaveR - 0.06, collarR - 0.10, eaveY + 0.02, collarY - 0.12, C_SOFFIT_WOOD, C_WOOD_DARK, baseY);
  emitOctagonalScallopedValance(trimBuf, f, 0, 0, eaveR, eaveY + 0.04, 0.48, 6, C_KIOSK_TRIM_RED, baseY);

  // 5) Rounded scalloped terracotta dome cupola + delicate brass cross/weathervane spire
  emitTerracottaDomeCupola(trimBuf, roofBuf, f, baseY, collarY - 0.06);
}

/**
 * Iconic small octagonal coffee/tinto/lotería kiosks along the Cra. 50 west edge.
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

  emitOctagonalDrum(wallsBuf, f, cu, cw, radius * 0.84, radius * 0.82, buryRel, counterTop - 0.08, C_STONE_LIGHT, C_STONE_DARK, false, baseY);
  emitOctagonalDrum(trimBuf, f, cu, cw, radius * 0.90, radius * 0.90, counterTop - 0.08, counterTop + 0.04, C_STONE_WARM, C_STONE_LIGHT, true, baseY);
  emitOctagonalDrum(trimBuf, f, cu, cw, radius * 0.78, radius * 0.78, counterTop + 0.04, eaveY, C_GLASS_DARK, C_WOOD_DARK, false, baseY);
  emitBox(trimBuf, f, cu - 0.55, cu + 0.55, counterTop + 0.35, counterTop + 1.05, cw - radius * 0.80, cw - radius * 0.74, C_KIOSK_ACCENT, { baseY });
  emitFastOctagonalDrum(roofBuf, f, cu, cw, radius * 1.18, 0.08, eaveY - 0.06, eaveY + 1.12, C_ROOF_GREEN, C_ROOF_GREEN_ALT, true, baseY);
  emitOctagonalScallopedValance(trimBuf, f, cu, cw, radius * 1.18, eaveY - 0.04, 0.24, 3, C_ROOF_TRIM_GREEN, baseY);
  emitBox(trimBuf, f, cu - 0.08, cu + 0.08, eaveY + 1.10, eaveY + 1.32, cw - 0.08, cw + 0.08, C_ROOF_TRIM_GREEN, { baseY });
}

/**
 * Raised concrete planter bed (`matera`) holding lush green turf, ornamental shrubs & variegated
 * cinta grasses, automatically buried on the downhill side for Caldas' ~4.5 m natural slope.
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

  emitBox(wallsBuf, f, u0, u1, buryRel, wallHeightAboveHigh - 0.09, w0, w1, C_STONE_LIGHT, { baseY, top: false });
  emitBox(trimBuf, f, u0 - 0.04, u1 + 0.04, wallHeightAboveHigh - 0.09, wallHeightAboveHigh, w0 - 0.04, w1 + 0.04, C_STONE_WARM, { baseY });
  const nUp: Vec3 = { x: 0, y: 1, z: 0 };
  pushArchQuad(
    wallsBuf,
    toWorld(f, u0 + rimT, wallHeightAboveHigh - 0.04, w1 - rimT, baseY),
    toWorld(f, u1 - rimT, wallHeightAboveHigh - 0.04, w1 - rimT, baseY),
    toWorld(f, u1 - rimT, wallHeightAboveHigh - 0.04, w0 + rimT, baseY),
    toWorld(f, u0 + rimT, wallHeightAboveHigh - 0.04, w0 + rimT, baseY),
    nUp, 0, 0, 1, 1, C_GRASS_RICH, 0.94, 1.0, STYLE_STUCCO
  );

  // Rich layered understory shrubs (dark emerald, bright lime duranta, yellow/red flowering) + cinta clumps
  const bedBaseY = baseY + wallHeightAboveHigh - 0.04;
  const cx = (u0 + u1) * 0.5;
  const cz = (w0 + w1) * 0.5;
  const spanU = u1 - u0;
  const spanW = w1 - w0;
  const seed = Math.abs(Math.round(cx * 3 + cz * 7));
  const kinds: ReadonlyArray<'dark' | 'lime' | 'yellow_flower' | 'red_flower'> = [
    'lime',
    'dark',
    'yellow_flower',
    'red_flower',
  ];

  // Fill bed edges with lush low shrubs and spiky variegated cinta tufts
  emitOrnamentalShrub(trimBuf, f, u0 + spanU * 0.24, w0 + spanW * 0.30, 0.95, 1.15, kinds[seed % 4], bedBaseY);
  emitOrnamentalShrub(trimBuf, f, u1 - spanU * 0.24, w1 - spanW * 0.30, 1.05, 1.28, kinds[(seed + 1) % 4], bedBaseY);
  emitOrnamentalShrub(trimBuf, f, u0 + spanU * 0.72, w0 + spanW * 0.28, 0.88, 1.02, kinds[(seed + 2) % 4], bedBaseY);
  emitOrnamentalShrub(trimBuf, f, u0 + spanU * 0.28, w1 - spanW * 0.26, 0.86, 0.98, kinds[(seed + 3) % 4], bedBaseY);

  // Variegated cinta groundcover border tufts matching Photo 3 foreground
  const borderSignW = cz > 0 ? -1 : 1;
  const borderW = cz + borderSignW * (spanW * 0.36);
  emitVariegatedCintaClump(trimBuf, f, u0 + spanU * 0.20, borderW, 1.05, bedBaseY);
  emitVariegatedCintaClump(trimBuf, f, cx, borderW, 0.96, bedBaseY);
  emitVariegatedCintaClump(trimBuf, f, u1 - spanU * 0.20, borderW, 1.10, bedBaseY);
}

/** Modern minimalist concrete park bench matching the plaza perimeter. */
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
  // Subtle variegated cinta grass skirt around the base of each signature palm
  emitVariegatedCintaClump(trimBuf, f, cu - radius * 0.45, cw + radius * 0.32, 0.92, baseY + 0.44);
  emitVariegatedCintaClump(trimBuf, f, cu + radius * 0.42, cw - radius * 0.30, 0.88, baseY + 0.44);
}

/** Sleek slender dark-charcoal modern park lamp post (`luminaria`). */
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

/** Corner monuments with sculpted dark-bronze busts. */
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
    emitBox(trimBuf, f, cu - 0.19, cu + 0.19, 1.56, 1.72, cw + 0.44, cw + 0.49, C_FLAG_YELLOW, { baseY });
    emitBox(trimBuf, f, cu - 0.19, cu + 0.19, 1.43, 1.56, cw + 0.44, cw + 0.49, C_FLAG_BLUE, { baseY });
    emitBox(trimBuf, f, cu - 0.19, cu + 0.19, 1.31, 1.43, cw + 0.44, cw + 0.49, C_FLAG_RED, { baseY });
    bustBaseY = 2.42;
  } else {
    emitOctagonalDrum(wallsBuf, f, cu, cw, 1.55, 1.52, buryRel, 0.24, C_STONE_DARK, C_STONE_LIGHT, true, baseY);
    emitOctagonalDrum(wallsBuf, f, cu, cw, 1.24, 1.22, 0.24, 0.48, C_STONE_LIGHT, C_STONE_WARM, true, baseY);
    emitOctagonalDrum(trimBuf, f, cu, cw, 0.92, 0.90, 0.48, 0.72, C_STONE_WARM, C_STONE_LIGHT, true, baseY);
    emitBox(wallsBuf, f, cu - 0.36, cu + 0.36, 0.72, 2.18, cw - 0.36, cw + 0.36, C_STONE_WARM, { baseY });
    emitBox(trimBuf, f, cu - 0.24, cu + 0.24, 1.15, 1.78, cw - 0.39, cw - 0.36, C_BRONZE, { baseY });
    bustBaseY = 2.18;
  }

  emitBox(trimBuf, f, cu - 0.16, cu + 0.16, bustBaseY, bustBaseY + 0.12, cw - 0.14, cw + 0.14, C_BRONZE, { baseY });
  emitBox(trimBuf, f, cu - 0.28, cu + 0.28, bustBaseY + 0.12, bustBaseY + 0.44, cw - 0.16, cw + 0.16, C_BRONZE, { baseY });
  emitBox(trimBuf, f, cu - 0.13, cu + 0.13, bustBaseY + 0.44, bustBaseY + 0.80, cw - 0.14, cw + 0.14, C_BRONZE, { baseY });
}

/** Raised east-corner concrete terrace decks bordered by black wrought-iron fencing. */
function emitEastCornerTerraces(
  f: ParqueFrame,
  wallsBuf: ArchLayerBuffer,
  trimBuf: ArchLayerBuffer
): void {
  {
    const baseY = f.sampleY(22.2, 18.8);
    const h = 0.72;
    emitBox(wallsBuf, f, 21.4, 24.4, -1.25, h - 0.06, 12.2, 21.6, C_STONE_LIGHT, { baseY, top: false });
    emitBox(trimBuf, f, 21.4, 24.4, h - 0.06, h, 12.2, 21.6, C_PLAZA_TILE, { baseY });
    emitFenceRun(trimBuf, f, 24.25, 12.35, 24.25, 21.45, h, 0.95, C_IRON_BLACK, baseY);
    emitFenceRun(trimBuf, f, 21.55, 21.45, 24.25, 21.45, h, 0.95, C_IRON_BLACK, baseY);
  }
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

  // 1) Hero octagonal central gazebo (terracotta scalloped roof & dome + blue reflecting pool + iron fence)
  emitCentralGazebo(f, wallsBuf, trimBuf, roofBuf);

  // 2) Two iconic octagonal dark-green-roofed kiosks along Cra. 50 (west side)
  for (const k of PARQUE_SIDE_KIOSKS) {
    emitSideOctagonalKiosk(f, wallsBuf, trimBuf, roofBuf, k.u, k.w, k.radius);
  }

  // 3) Four symmetrical quadrants of raised concrete planter beds (`materas`) filled with shrubs & cinta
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

  // 4) Signature botanical park flora baked around the blue pool ring (zero extra draw calls!)
  // Chunky annular-ringed Phoenix palms (`palma_fenix`) flanking the kiosk (Photos 1 & 3)
  for (const [pu, pw, ph, rot] of [
    [-8.1, -7.8, 8.4, 0.3], // NW signature ringed palm
    [8.1, -7.8, 8.8, 1.4], // NE signature ringed palm (Photo 1 right)
    [-8.1, 7.8, 8.2, 2.1], // SW foreground close-up ringed palm (Photo 3 left)
    [8.1, 7.8, 7.9, 0.8], // SE framing ringed palm
  ] as const) {
    emitTreeRing(f, trimBuf, pu, pw, 1.38);
    emitPhoenixPalm(wallsBuf, trimBuf, f, pu, pw, ph, rot);
  }

  // Multi-head Yuca / Dracaena spiked rosettes behind & beside the kiosk (Photos 1 & 3)
  emitDracaenaYuca(wallsBuf, trimBuf, f, -9.8, -5.6, 4.4, 0.5);
  emitDracaenaYuca(wallsBuf, trimBuf, f, 9.8, -5.8, 4.1, 2.2);
  emitDracaenaYuca(wallsBuf, trimBuf, f, 10.2, 5.4, 3.8, 1.1);
  emitDracaenaYuca(wallsBuf, trimBuf, f, -10.2, 5.6, 3.9, 3.0);

  // Extra bright chartreuse duranta & flowering shrubs framing the blue pool perimeter (Photos 2 & 3)
  const ringShrubs: ReadonlyArray<{ u: number; w: number; r: number; h: number; v: 'lime' | 'dark' | 'yellow_flower' | 'red_flower' }> = [
    { u: 6.4, w: -8.8, r: 1.05, h: 1.45, v: 'lime' },
    { u: -6.4, w: -8.8, r: 0.96, h: 1.25, v: 'yellow_flower' },
    { u: 6.6, w: 8.6, r: 1.02, h: 1.32, v: 'dark' },
    { u: -6.5, w: 8.6, r: 0.98, h: 1.28, v: 'lime' },
    { u: -8.9, w: -2.8, r: 0.88, h: 1.12, v: 'yellow_flower' },
    { u: 8.9, w: 2.8, r: 0.92, h: 1.22, v: 'lime' },
  ];
  for (const rs of ringShrubs) {
    const sy = f.sampleY(rs.u, rs.w);
    emitOrnamentalShrub(trimBuf, f, rs.u, rs.w, rs.r, rs.h, rs.v, sy);
    emitVariegatedCintaClump(trimBuf, f, rs.u + 0.65, rs.w + 0.45, 0.94, sy);
  }

  // 5) Modern concrete park benches lining axial walkways & perimeter
  for (const bu of [-13.5, -8.5, 8.5, 13.5]) {
    emitConcreteBench(f, trimBuf, bu, 23.2, true);
    emitConcreteBench(f, trimBuf, bu, -23.4, true);
  }
  for (const bw of [-16.0, -7.2, 7.2, 16.0]) {
    emitConcreteBench(f, trimBuf, -22.8, bw, false);
  }
  for (const bw of [-13.0, 13.0]) {
    emitConcreteBench(f, trimBuf, -3.5, bw, false);
    emitConcreteBench(f, trimBuf, 3.5, bw, false);
  }
  for (const bu of [-12.5, 12.5]) {
    emitConcreteBench(f, trimBuf, bu, -3.5, true);
    emitConcreteBench(f, trimBuf, bu, 3.5, true);
  }

  // 6) Two monumental corner bronze busts
  for (const m of PARQUE_MONUMENTS) {
    emitMonument(f, wallsBuf, trimBuf, m.u, m.w, m.style);
  }

  // 7) Raised east-corner terraces with black wrought-iron fencing
  emitEastCornerTerraces(f, wallsBuf, trimBuf);

  // 8) Sleek dark modern park lamps along the walkways & central ring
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
 * Lightweight mid/far LOD silhouette preserving the iconic terracotta-red kiosk roof & dome,
 * cobalt-blue reflecting pool ring, both west mini-kiosks, and the 4 lush green planter quadrants.
 */
export function emitParquePrincipalMid(
  anchor: TileBuilding,
  buf: FastLayerBuffer,
  gradedGrid?: DecodedHeightGrid,
  tileSizeM = 500
): boolean {
  const f = resolveParquePrincipalFrame(anchor, gradedGrid, tileSizeM);
  const y0 = f.floorY;

  // Blue pool basin ring silhouette
  emitFastOctagonalDrum(buf, f, 0, 0, 7.45, 7.45, -0.8, 0.44, C_STONE_LIGHT, C_POOL_BLUE_TILE, true, y0);
  // Central gazebo silhouette (white podium + red balustrade/columns + terracotta scalloped roof & dome)
  emitFastOctagonalDrum(buf, f, 0, 0, 4.22, 4.18, 0.44, 1.06, C_PODIUM_WHITE, C_STONE_LIGHT, true, y0);
  emitFastOctagonalDrum(buf, f, 0, 0, 3.55, 3.55, 1.06, 4.18, C_BALUSTRADE_RED, C_WOOD_DARK, false, y0);
  emitFastOctagonalDrum(buf, f, 0, 0, 4.92, 1.24, 4.18, 6.16, C_KIOSK_ROOF_RED, C_KIOSK_ROOF_RED_ALT, false, y0);
  emitFastOctagonalDrum(buf, f, 0, 0, 1.32, 0.14, 6.16, 7.48, C_KIOSK_ROOF_RED, C_KIOSK_ROOF_RED_ALT, true, y0);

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
