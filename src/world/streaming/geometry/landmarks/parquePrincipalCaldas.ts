import type { ArchLayerBuffer } from '../../../../game3d/buildingArchitecture';
import {
  PARQUE_BENCHES,
  PARQUE_BRIDGE_CHEEK_W,
  PARQUE_BRIDGE_HALF_WIDTH_U,
  PARQUE_BRIDGE_INNER_W,
  PARQUE_BRIDGE_OUTER_W,
  PARQUE_BRIDGE_PARAPET_TOP_Y,
  PARQUE_BRIDGE_TOP_Y,
  PARQUE_CENTRAL_DECK_TOP_Y,
  PARQUE_CENTRAL_FENCE_HEIGHT_M,
  PARQUE_CENTRAL_PODIUM_TOP_Y,
  PARQUE_CENTRAL_POOL_BASIN_R,
  PARQUE_CENTRAL_POOL_CURB_TOP_Y,
  PARQUE_CENTRAL_POOL_INNER_R,
  PARQUE_CENTRAL_POOL_OUTER_R,
  PARQUE_EAST_TERRACES,
  PARQUE_GAZEBO_COL_R,
  PARQUE_GAZEBO_SEGS,
  PARQUE_GAZEBO_UPHILL_CLEARANCE_M,
  PARQUE_INNER_STAIRS_COUNT,
  PARQUE_INNER_STAIRS_TREAD_M,
  PARQUE_INNER_STAIRS_W_START,
  PARQUE_MONUMENTS,
  PARQUE_POOL_ISLANDS,
  PARQUE_POOL_SEGS,
  PARQUE_PRINCIPAL_ANCHOR_OSM_ID,
  PARQUE_RAISED_PLANTERS,
  PARQUE_SHRUB_RINGS,
  PARQUE_SIDE_KIOSKS,
  PARQUE_TREE_RINGS,
  isParqueGazeboStairBay,
  isParquePoolBridgeOpening,
  resolveParquePlanterElevation,
  resolveParquePrincipalCenterFromPts,
  resolveParqueTreeRingElevation,
  solveParquePrincipalOuterStairs,
  type ParquePrincipalLayoutFrame,
} from '../../../../game/parquePrincipalLayout';
import type { DecodedHeightGrid, TileBuilding } from '../../types';
import {
  BUILDING_BURY_DEPTH_M,
  dmToGameY,
  type FastLayerBuffer,
} from '../common';
import { sampleLocalTileHeightY } from '../terrain';
import {
  PLAZA_ASSET_SPECS,
  STYLE_STUCCO,
  emitBox,
  emitFastBox,
  emitFastOctagonalDrum,
  emitOctagonalDrum,
  emitPolygonDrum as kitEmitPolygonDrum,
  emitSlopeAdaptedStairFlight,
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
const C_GRASS_RICH: RGB = [0.19, 0.35, 0.15]; // lush green raised planter lawn beds harmonized with TreeSystem
const C_GRASS_ALT: RGB = [0.23, 0.39, 0.17];
const C_SOIL_DARK: RGB = [0.17, 0.12, 0.08];
const C_CINTA_LEAF: RGB = [0.22, 0.36, 0.16]; // grounded green cinta groundcover
const C_CINTA_VARIEGATED: RGB = [0.34, 0.48, 0.25]; // soft sage-tipped cinta blades (no blinding ivory)

const C_GLASS_DARK: RGB = [0.11, 0.14, 0.17];
const C_BRONZE: RGB = [0.24, 0.20, 0.16];
const C_BRASS_GOLD: RGB = [0.84, 0.67, 0.24]; // gazebo finial spire, fence spear tips & shield gold
const C_FLAG_YELLOW: RGB = [0.92, 0.76, 0.14];
const C_FLAG_BLUE: RGB = [0.10, 0.24, 0.62];
const C_FLAG_RED: RGB = [0.78, 0.16, 0.18];
const C_KIOSK_ACCENT: RGB = [0.78, 0.24, 0.18];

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

const CENTRAL_POOL_OUTER_R = PARQUE_CENTRAL_POOL_OUTER_R;
const GAZEBO_UPHILL_CLEARANCE_M = PARQUE_GAZEBO_UPHILL_CLEARANCE_M;

/**
 * Resolves the world-Y elevation base of the central gazebo & cobalt reflecting pool so
 * the entire circular basin, water, coping rim, and podium sit cleanly above the highest
 * uphill perimeter point on Caldas' natural slope (with zero burial on the SE side).
 */
export function resolveCentralGazeboBaseY(f: ParqueFrame): number {
  let maxRimY = f.floorY;
  const segs = PARQUE_POOL_SEGS;
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const sy = f.sampleY(Math.cos(a) * CENTRAL_POOL_OUTER_R, Math.sin(a) * CENTRAL_POOL_OUTER_R);
    if (sy > maxRimY) maxRimY = sy;
  }
  return maxRimY + GAZEBO_UPHILL_CLEARANCE_M;
}

/**
 * Resolves the full walkable & stair-adapted layout frame for Parque Principal de Caldas
 * (shared between `tilePhysicsAdapter.ts` colliders and `geo.ts` walkable surface heights).
 */
export function resolveParquePrincipalWalkableFrame(
  anchor: TileBuilding,
  gradedGrid?: DecodedHeightGrid,
  tileSizeM = 500,
  worldOffsetX = 0,
  worldOffsetZ = 0
): ParquePrincipalLayoutFrame {
  const f = resolveParquePrincipalFrame(anchor, gradedGrid, tileSizeM);
  const baseY = resolveCentralGazeboBaseY(f);
  const { south, north } = solveParquePrincipalOuterStairs(f.sampleY, baseY);
  return {
    cx: f.ox + worldOffsetX,
    cz: f.oz + worldOffsetZ,
    baseY,
    southStair: south,
    northStair: north,
  };
}

/**
 * Resolves the elevation base of a west-side octagonal mini-kiosk so its stone plinth sits
 * cleanly above the highest uphill corner around its perimeter.
 */
function resolveSideKioskBaseY(f: ParqueFrame, cu: number, cw: number, radius: number): { baseY: number; minY: number } {
  const centerY = f.sampleY(cu, cw);
  let maxY = centerY;
  let minY = centerY;
  const rSample = radius * 0.92;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const sy = f.sampleY(cu + Math.cos(a) * rSample, cw + Math.sin(a) * rSample);
    if (sy > maxY) maxY = sy;
    if (sy < minY) minY = sy;
  }
  return { baseY: maxY + GAZEBO_UPHILL_CLEARANCE_M, minY };
}

/** Thin adapter forwarding to shared watertight `kit.emitPolygonDrum` (default `capBottom: true`). */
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
  capCol?: RGB,
  capBottom = true
): void {
  kitEmitPolygonDrum(buf, f, cu, cw, segs, rBot, rTop, yBot, yTop, colA, colB, {
    capTop,
    capBottom,
    angleOffset,
    baseY,
    capTopCol: capCol,
    capBottomCol: colB,
  });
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
    // Upper continuous scalloped fascia band (outer + dark inner reverse face so no strip vanishes from below)
    const nInBand = toWorldDir(f, -Math.cos(am), 0, -Math.sin(am));
    pushArchQuad(
      buf,
      toWorld(f, u0, yTop - bandDrop, w0, baseY),
      toWorld(f, u1, yTop - bandDrop, w1, baseY),
      toWorld(f, u1, yTop, w1, baseY),
      toWorld(f, u0, yTop, w0, baseY),
      n, 0, 0, 1, 1, col, 0.9, 1.0
    );
    pushArchQuad(
      buf,
      toWorld(f, u1, yTop - bandDrop, w1, baseY),
      toWorld(f, u0, yTop - bandDrop, w0, baseY),
      toWorld(f, u0, yTop, w0, baseY),
      toWorld(f, u1, yTop, w1, baseY),
      nInBand, 0, 0, 1, 1, C_WOOD_DARK, 0.85, 0.92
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
      toWorld(f, cu + cos0 * rInner + tx, yInner - 0.08, cw + sin0 * rInner + tz, baseY),
      toWorld(f, cu + cos0 * rInner - tx, yInner - 0.08, cw + sin0 * rInner - tz, baseY),
      nDown, 0, 0, 1, 1, rafterCol, 0.82, 0.90
    );
  }

  // Close the inner apex beneath the cupola so no sky hole is visible from inside the kiosk
  if (rInner > 0.01) {
    const yApex = yInner + 0.08;
    const bossR = Math.min(0.24, rInner * 0.35);
    const bossBotY = yApex - 0.14;
    const bossTopY = yApex + 0.02;
    const centerApex = toWorld(f, cu, yApex, cw, baseY);
    const bossCenterBot = toWorld(f, cu, bossBotY, cw, baseY);
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2 + Math.PI / segs;
      const a1 = ((i + 1) / segs) * Math.PI * 2 + Math.PI / segs;
      const am = (a0 + a1) * 0.5;
      const cos0 = Math.cos(a0), sin0 = Math.sin(a0);
      const cos1 = Math.cos(a1), sin1 = Math.sin(a1);
      pushArchTri(
        buf,
        toWorld(f, cu + cos0 * rInner, yInner, cw + sin0 * rInner, baseY),
        toWorld(f, cu + cos1 * rInner, yInner, cw + sin1 * rInner, baseY),
        centerApex,
        nDown, 0, 0, 1, 0, 0.5, 1,
        plankCol, 0.94, 0.94, 0.90
      );

      // Continue radial hip rafter smoothly from the collar ring into the central timber boss
      const tx = -sin0 * 0.085;
      const tz = cos0 * 0.085;
      const rafterEndR = Math.max(0, bossR * 0.7);
      pushArchQuad(
        buf,
        toWorld(f, cu + cos0 * rInner - tx, yInner - 0.08, cw + sin0 * rInner - tz, baseY),
        toWorld(f, cu + cos0 * rInner + tx, yInner - 0.08, cw + sin0 * rInner + tz, baseY),
        toWorld(f, cu + cos0 * rafterEndR + tx, yApex - 0.08, cw + sin0 * rafterEndR + tz, baseY),
        toWorld(f, cu + cos0 * rafterEndR - tx, yApex - 0.08, cw + sin0 * rafterEndR - tz, baseY),
        nDown, 0, 0, 1, 1, rafterCol, 0.90, 0.86
      );

      // Central octagonal wooden boss medallion where all 8 rafters converge
      const nSide = toWorldDir(f, Math.cos(am), 0, Math.sin(am));
      pushArchQuad(
        buf,
        toWorld(f, cu + cos0 * bossR, bossBotY, cw + sin0 * bossR, baseY),
        toWorld(f, cu + cos1 * bossR, bossBotY, cw + sin1 * bossR, baseY),
        toWorld(f, cu + cos1 * bossR, bossTopY, cw + sin1 * bossR, baseY),
        toWorld(f, cu + cos0 * bossR, bossTopY, cw + sin0 * bossR, baseY),
        nSide, 0, 0, 1, 1, rafterCol, 0.82, 0.88
      );
      pushArchTri(
        buf,
        toWorld(f, cu + cos0 * bossR, bossBotY, cw + sin0 * bossR, baseY),
        toWorld(f, cu + cos1 * bossR, bossBotY, cw + sin1 * bossR, baseY),
        bossCenterBot,
        nDown, 0, 0, 1, 0, 0.5, 1,
        rafterCol, 0.84, 0.84, 0.80
      );
    }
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
    pushArchQuad(
      buf,
      toWorld(f, u1 + nu, ry, w1 + nw, baseY),
      toWorld(f, u0 + nu, ry, w0 + nw, baseY),
      toWorld(f, u0 - nu, ry, w0 - nw, baseY),
      toWorld(f, u1 - nu, ry, w1 - nw, baseY),
      { x: 0, y: -1, z: 0 }, 0, 0, 1, 1, col
    );
    pushArchQuad(
      buf,
      toWorld(f, u0 - nu, ry, w0 - nw, baseY),
      toWorld(f, u0 + nu, ry, w0 + nw, baseY),
      toWorld(f, u0 + nu, ry + rh, w0 + nw, baseY),
      toWorld(f, u0 - nu, ry + rh, w0 - nw, baseY),
      toWorldDir(f, -tu, 0, -tw), 0, 0, 1, 1, col
    );
    pushArchQuad(
      buf,
      toWorld(f, u1 + nu, ry, w1 + nw, baseY),
      toWorld(f, u1 - nu, ry, w1 - nw, baseY),
      toWorld(f, u1 - nu, ry + rh, w1 - nw, baseY),
      toWorld(f, u1 + nu, ry + rh, w1 + nw, baseY),
      toWorldDir(f, tu, 0, tw), 0, 0, 1, 1, col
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
    pushArchQuad(
      buf,
      toWorld(f, bu + nu, ya, bw + nw, baseY),
      toWorld(f, au + nu, ya, aw + nw, baseY),
      toWorld(f, au - nu, ya, aw - nw, baseY),
      toWorld(f, bu - nu, ya, bw - nw, baseY),
      { x: 0, y: -1, z: 0 }, 0, 0, 1, 1, col
    );
    pushArchQuad(
      buf,
      toWorld(f, au - nu, ya, aw - nw, baseY),
      toWorld(f, au + nu, ya, aw + nw, baseY),
      toWorld(f, au + nu, yb, aw + nw, baseY),
      toWorld(f, au - nu, yb, aw - nw, baseY),
      toWorldDir(f, -tu, 0, -tw), 0, 0, 1, 1, col
    );
    pushArchQuad(
      buf,
      toWorld(f, bu + nu, ya, bw + nw, baseY),
      toWorld(f, bu - nu, ya, bw - nw, baseY),
      toWorld(f, bu - nu, yb, bw - nw, baseY),
      toWorld(f, bu + nu, yb, bw + nw, baseY),
      toWorldDir(f, tu, 0, tw), 0, 0, 1, 1, col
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
  const baseY = resolveCentralGazeboBaseY(f);
  const minCornerY = Math.min(
    f.sampleY(-4.5, -4.5),
    f.sampleY(4.5, -4.5),
    f.sampleY(-4.5, 4.5),
    f.sampleY(4.5, 4.5)
  );
  const buryRel = Math.min(-0.95, minCornerY - baseY - 0.6);

  const podiumTop = PARQUE_CENTRAL_PODIUM_TOP_Y;
  const colBot = podiumTop;
  const colTop = 4.18;

  // 1) Cobalt-blue ceramic-tiled circular reflecting pool (`espejo de agua azul`)
  const poolSegs = PARQUE_POOL_SEGS;
  const poolInnerR = PARQUE_CENTRAL_POOL_INNER_R;
  const poolOuterR = PARQUE_CENTRAL_POOL_BASIN_R;
  const wallOuterR = CENTRAL_POOL_OUTER_R;
  const curbTopY = PARQUE_CENTRAL_POOL_CURB_TOP_Y;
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
    const isBridgeOpening = isParquePoolBridgeOpening(Math.sin(am));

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
      emitFenceRun(trimBuf, f, cos0 * fR, sin0 * fR, cos1 * fR, sin1 * fR, curbTopY, PARQUE_CENTRAL_FENCE_HEIGHT_M, C_IRON_BLACK, baseY, true);
    }
  }

  // 4 raised cobalt-blue tiled planter islands inside the blue basin
  for (const isl of PARQUE_POOL_ISLANDS) {
    emitPolygonDrum(wallsBuf, f, isl.u, isl.w, 10, isl.r, isl.r, floorTileY, curbTopY + 0.02, C_POOL_BLUE_TILE, C_POOL_BLUE_ALT, false, baseY);
    emitPolygonDrum(trimBuf, f, isl.u, isl.w, 10, isl.r + 0.05, isl.r + 0.05, curbTopY, curbTopY + 0.08, C_STONE_WARM, C_STONE_LIGHT, true, baseY);
    // Lush green soil/turf bed framed inside the stone coping rim so the veraneras grow out of greenery
    emitPolygonDrum(wallsBuf, f, isl.u, isl.w, 10, isl.r - 0.06, isl.r - 0.06, curbTopY + 0.075, curbTopY + 0.095, C_SOIL_DARK, C_GRASS_RICH, true, baseY);
    // Textured river boulders inside the island (real TreeSystem veranera shrubs planted via PARQUE_PRINCIPAL_TREES)
    emitPolygonDrum(trimBuf, f, isl.u - 0.24, isl.w + 0.18, 6, 0.42, 0.24, curbTopY + 0.06, curbTopY + 0.56, C_BOULDER_WARM, C_STONE_DARK, true, baseY, 0.4);
    emitPolygonDrum(trimBuf, f, isl.u + 0.28, isl.w - 0.16, 6, 0.36, 0.18, curbTopY + 0.06, curbTopY + 0.44, C_STONE_DARK, C_BOULDER_WARM, true, baseY, 1.1);
  }

  // 2) Elevated white-painted octagonal podium base + blue ceramic skirt + coping lip + wood deck
  emitOctagonalDrum(wallsBuf, f, 0, 0, 4.34, 4.34, buryRel, curbTopY - 0.02, C_POOL_BLUE_TILE, C_POOL_BLUE_ALT, false, baseY);
  emitOctagonalDrum(wallsBuf, f, 0, 0, 4.22, 4.18, curbTopY - 0.04, podiumTop - 0.14, C_PODIUM_WHITE, C_STONE_LIGHT, false, baseY);
  emitOctagonalDrum(trimBuf, f, 0, 0, 4.32, 4.28, podiumTop - 0.14, podiumTop + 0.02, C_STONE_WARM, C_PODIUM_WHITE, true, baseY);
  emitOctagonalDrum(trimBuf, f, 0, 0, 3.92, 3.92, podiumTop + 0.02, PARQUE_CENTRAL_DECK_TOP_Y, C_DECK_FLOOR, C_WOOD_GOLD, true, baseY);

  // Pedestrian access bridge & slope-adapted stone stairs across the blue pool on South (+w) and North (-w)
  const { south: southStair, north: northStair } = solveParquePrincipalOuterStairs(f.sampleY, baseY);
  const bridgeInnerW = PARQUE_BRIDGE_INNER_W;
  const bridgeOuterW = PARQUE_BRIDGE_OUTER_W;
  const bridgeHalfU = PARQUE_BRIDGE_HALF_WIDTH_U;
  const cheekW = PARQUE_BRIDGE_CHEEK_W;
  const bridgeTop = PARQUE_BRIDGE_TOP_Y;
  const bridgeParapetTop = PARQUE_BRIDGE_PARAPET_TOP_Y;

  for (const flight of [southStair, northStair] as const) {
    const sgn = flight.sgn;
    const wA = sgn * bridgeInnerW;
    const wB = sgn * bridgeOuterW;
    const bridgeBury = Math.min(-0.85, flight.buryRel);
    // Concrete bridge deck + solid foundation apron spanning the water channel down into the slope
    emitBox(wallsBuf, f, -bridgeHalfU, bridgeHalfU, bridgeBury, 0.38, Math.min(wA, wB), Math.max(wA, wB), C_STONE_LIGHT, { baseY, top: false });
    emitBox(trimBuf, f, -bridgeHalfU, bridgeHalfU, 0.38, bridgeTop, Math.min(wA, wB), Math.max(wA, wB), C_STONE_WARM, { baseY });
    for (const side of [-1, 1] as const) {
      const uLo = side < 0 ? -(bridgeHalfU + cheekW) : bridgeHalfU;
      const uHi = side < 0 ? -bridgeHalfU : bridgeHalfU + cheekW;
      emitBox(wallsBuf, f, uLo, uHi, bridgeBury, bridgeParapetTop - 0.04, Math.min(wA, wB), Math.max(wA, wB), C_STONE_LIGHT, { baseY, top: false });
      emitBox(trimBuf, f, uLo - 0.01, uHi + 0.01, bridgeParapetTop - 0.04, bridgeParapetTop, Math.min(wA, wB), Math.max(wA, wB), C_STONE_WARM, { baseY });
    }
    // Slope-adapted outer stone approach stairs with full-length sloped cheek walls (`zancas`),
    // contrasting vertical risers, and deep masonry burial seated flush into the sloped plaza
    emitSlopeAdaptedStairFlight(trimBuf, wallsBuf, f, flight, C_STONE_WARM, C_STONE_LIGHT, C_STONE_LIGHT, baseY);

    // 3 equal inner steps rising smoothly from the bridge deck (0.56 m) onto the gazebo deck (1.12 m)
    const innerStepRise = (PARQUE_CENTRAL_DECK_TOP_Y - bridgeTop) / PARQUE_INNER_STAIRS_COUNT;
    for (let st = 0; st < PARQUE_INNER_STAIRS_COUNT; st++) {
      const syTop = PARQUE_CENTRAL_DECK_TOP_Y - st * innerStepRise;
      const wStart = sgn * (PARQUE_INNER_STAIRS_W_START + st * PARQUE_INNER_STAIRS_TREAD_M);
      const wEnd = sgn * (PARQUE_INNER_STAIRS_W_START + (st + 1) * PARQUE_INNER_STAIRS_TREAD_M);
      const wLo = Math.min(wStart, wEnd);
      const wHi = Math.max(wStart, wEnd);
      emitBox(wallsBuf, f, -bridgeHalfU + 0.04, bridgeHalfU - 0.04, bridgeTop - 0.16, syTop - 0.05, wLo, wHi, C_STONE_LIGHT, { baseY, top: false });
      emitBox(trimBuf, f, -bridgeHalfU + 0.04, bridgeHalfU - 0.04, syTop - 0.05, syTop, wLo, wHi, C_STONE_WARM, { baseY });
    }
  }

  // 3) 8 heritage timber columns with painted red lower shafts + yellow/green collars (Photo 2)
  const segs = PARQUE_GAZEBO_SEGS;
  const colR = PARQUE_GAZEBO_COL_R;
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
    const isStairOpening = isParqueGazeboStairBay(i); // South (+w) and North (-w) stair entrances
    if (!isStairOpening) {
      // Iconic terracotta-red geometric lattice balustrade railing (Photos 2 & 3)
      emitGeometricBalustrade(trimBuf, f, u0, w0, u1, w1, colBot + 0.06, 0.96, C_BALUSTRADE_RED, baseY);
    }
    // Upper dark timber architrave ring beam connecting all 8 column capitals
    emitBox(trimBuf, f, Math.min(u0, u1) - 0.10, Math.max(u0, u1) + 0.10, colTop - 0.04, colTop + 0.20, Math.min(w0, w1) - 0.10, Math.max(w0, w1) + 0.10, C_WOOD_DARK, { baseY });
  }

  // 4) Iconic terracotta-red scalloped octagonal hipped roof + warm radial timber underside
  //    Pass `capBottom=false` ONLY because `emitOctagonalTimberSoffit` forms the flush interior ceiling.
  const eaveR = 4.92;
  const eaveY = colTop + 0.02;
  const collarR = 1.24;
  const collarY = colTop + 1.98;
  emitFastOctagonalDrum(roofBuf, f, 0, 0, eaveR, collarR, eaveY, collarY, C_KIOSK_ROOF_RED, C_KIOSK_ROOF_RED_ALT, false, baseY, false);
  emitOctagonalTimberSoffit(trimBuf, f, 0, 0, eaveR, collarR, eaveY, collarY - 0.04, C_SOFFIT_WOOD, C_WOOD_DARK, baseY);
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
  const { baseY, minY } = resolveSideKioskBaseY(f, cu, cw, radius);
  const buryRel = Math.min(-0.95, minY - baseY - 0.45);
  // Sized relative to character scale (ENTITY_SCALE=0.85 -> ~1.38 m tall, ~0.80 m elbow, ~1.00 m shoulders)
  const counterTop = 0.76;
  const eaveY = 1.66;
  const roofPeakY = eaveY + 0.72;
  const cabinR = radius * 0.80;
  const faceHalfW = Math.max(0.22, cabinR * 0.36);

  // Watertight stacked drums (`capTop=true, capBottom=true`) with slight vertical overlap
  // so neither the projecting counter slab nor the overhanging eave ever shows hollow gaps.
  emitOctagonalDrum(wallsBuf, f, cu, cw, radius * 0.84, radius * 0.82, buryRel, counterTop - 0.04, C_STONE_LIGHT, C_STONE_DARK, true, baseY, true);
  emitOctagonalDrum(trimBuf, f, cu, cw, radius * 0.94, radius * 0.94, counterTop - 0.06, counterTop + 0.04, C_STONE_WARM, C_STONE_LIGHT, true, baseY, true);
  emitOctagonalDrum(trimBuf, f, cu, cw, cabinR, cabinR, counterTop + 0.02, eaveY + 0.02, C_GLASS_DARK, C_WOOD_DARK, true, baseY, true);
  emitBox(trimBuf, f, cu - faceHalfW, cu + faceHalfW, counterTop + 0.38, eaveY - 0.08, cw - cabinR + 0.03, cw - cabinR + 0.07, C_KIOSK_ACCENT, { baseY });
  emitFastOctagonalDrum(roofBuf, f, cu, cw, radius * 1.20, 0.06, eaveY - 0.04, roofPeakY, C_ROOF_GREEN, C_ROOF_GREEN_ALT, true, baseY, true);
  emitOctagonalScallopedValance(trimBuf, f, cu, cw, radius * 1.20, eaveY - 0.02, 0.14, 3, C_ROOF_TRIM_GREEN, baseY);
  emitBox(trimBuf, f, cu - 0.05, cu + 0.05, roofPeakY - 0.04, roofPeakY + 0.14, cw - 0.05, cw + 0.05, C_ROOF_TRIM_GREEN, { baseY });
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
  const { yMin, yMax, bedY } = resolveParquePlanterElevation(f.sampleY, {
    u0,
    u1,
    w0,
    w1,
    wallHeightM: wallHeightAboveHigh,
  });
  const baseY = yMax;
  const buryRel = yMin - yMax - PLAZA_ASSET_SPECS.raisedPlanter.grounding.buryDepthM;
  const rimT = PLAZA_ASSET_SPECS.raisedPlanter.rimThicknessM;

  emitBox(wallsBuf, f, u0, u1, buryRel, wallHeightAboveHigh - 0.09, w0, w1, C_STONE_LIGHT, { baseY, top: false });
  // 4-sided hollow concrete coping rim (`bordillo`) leaving the central green bed open and recessed
  const innerRim = Math.min(rimT, (u1 - u0) * 0.4, (w1 - w0) * 0.4);
  const rimBot = wallHeightAboveHigh - 0.09;
  const rimTop = wallHeightAboveHigh;
  const lip = 0.04;
  emitBox(trimBuf, f, u0 - lip, u1 + lip, rimBot, rimTop, w0 - lip, w0 + innerRim, C_STONE_WARM, { baseY });
  emitBox(trimBuf, f, u0 - lip, u1 + lip, rimBot, rimTop, w1 - innerRim, w1 + lip, C_STONE_WARM, { baseY });
  emitBox(trimBuf, f, u0 - lip, u0 + innerRim, rimBot, rimTop, w0 + innerRim, w1 - innerRim, C_STONE_WARM, { baseY });
  emitBox(trimBuf, f, u1 - innerRim, u1 + lip, rimBot, rimTop, w0 + innerRim, w1 - innerRim, C_STONE_WARM, { baseY });

  const nUp: Vec3 = { x: 0, y: 1, z: 0 };
  pushArchQuad(
    wallsBuf,
    toWorld(f, u0 + innerRim, wallHeightAboveHigh - 0.04, w1 - innerRim, baseY),
    toWorld(f, u1 - innerRim, wallHeightAboveHigh - 0.04, w1 - innerRim, baseY),
    toWorld(f, u1 - innerRim, wallHeightAboveHigh - 0.04, w0 + innerRim, baseY),
    toWorld(f, u0 + innerRim, wallHeightAboveHigh - 0.04, w0 + innerRim, baseY),
    nUp, 0, 0, 1, 1, C_GRASS_RICH, 0.94, 1.0, STYLE_STUCCO
  );

  // Variegated cinta groundcover border tufts (real shrubs planted via TreeSystem in PARQUE_PRINCIPAL_TREES)
  const bedBaseY = bedY;
  const cx = (u0 + u1) * 0.5;
  const cz = (w0 + w1) * 0.5;
  const spanU = u1 - u0;
  const spanW = w1 - w0;
  const borderSignW = cz > 0 ? -1 : 1;
  const borderW = cz + borderSignW * (spanW * 0.36);
  emitVariegatedCintaClump(trimBuf, f, u0 + spanU * 0.20, borderW, 0.92, bedBaseY);
  emitVariegatedCintaClump(trimBuf, f, cx, borderW, 0.86, bedBaseY);
  emitVariegatedCintaClump(trimBuf, f, u1 - spanU * 0.20, borderW, 0.94, bedBaseY);
}

/** Emits a Y-rotated rectangular box centered at `(cu, cw)` with yaw `yawRad` (`0` = local X along `+u`). */
function emitRotatedBox(
  buf: ArchLayerBuffer,
  f: ParqueFrame,
  cu: number,
  cw: number,
  yawRad: number,
  lx0: number,
  lx1: number,
  lz0: number,
  lz1: number,
  y0: number,
  y1: number,
  col: RGB,
  baseY: number,
  top = true,
  bottom = true
): void {
  const cos = Math.cos(yawRad);
  const sin = Math.sin(yawRad);
  const pt = (lx: number, ly: number, lz: number): Vec3 =>
    toWorld(f, cu + lx * cos - lz * sin, ly, cw + lx * sin + lz * cos, baseY);
  const nDir = (nx: number, ny: number, nz: number): Vec3 =>
    toWorldDir(f, nx * cos - nz * sin, ny, nx * sin + nz * cos);
  const s = 0.12;
  const h = (y1 - y0) * s;
  const wx = (lx1 - lx0) * s;
  const wz = (lz1 - lz0) * s;

  const p000 = pt(lx0, y0, lz0);
  const p100 = pt(lx1, y0, lz0);
  const p101 = pt(lx1, y0, lz1);
  const p001 = pt(lx0, y0, lz1);
  const p010 = pt(lx0, y1, lz0);
  const p110 = pt(lx1, y1, lz0);
  const p111 = pt(lx1, y1, lz1);
  const p011 = pt(lx0, y1, lz1);

  pushArchQuad(buf, p001, p101, p111, p011, nDir(0, 0, 1), 0, 0, wx, h, col, 0.9, 1.0, STYLE_STUCCO);
  pushArchQuad(buf, p100, p000, p010, p110, nDir(0, 0, -1), 0, 0, wx, h, col, 0.9, 1.0, STYLE_STUCCO);
  pushArchQuad(buf, p101, p100, p110, p111, nDir(1, 0, 0), 0, 0, wz, h, col, 0.9, 1.0, STYLE_STUCCO);
  pushArchQuad(buf, p000, p001, p011, p010, nDir(-1, 0, 0), 0, 0, wz, h, col, 0.9, 1.0, STYLE_STUCCO);
  if (top) {
    pushArchQuad(buf, p011, p111, p110, p010, nDir(0, 1, 0), 0, 0, wx, wz, col, 1.0, 1.0, STYLE_STUCCO);
  }
  if (bottom) {
    pushArchQuad(buf, p000, p100, p101, p001, nDir(0, -1, 0), 0, 0, wx, wz, col, 0.78, 0.78, STYLE_STUCCO);
  }
}

/** Modern minimalist concrete park bench matching the plaza perimeter (supports diagonal `yawRad` facing the fountain). */
function emitConcreteBench(
  f: ParqueFrame,
  trimBuf: ArchLayerBuffer,
  cu: number,
  cw: number,
  alongU: boolean,
  yawRad?: number
): void {
  const baseY = f.sampleY(cu, cw);
  const spec = PLAZA_ASSET_SPECS.concreteBench;
  const halfLen = spec.halfLenM;
  const halfDep = spec.halfDepM;
  const legH = spec.legHeightM;
  const slabH = spec.slabHeightM;
  const bury = -spec.grounding.buryDepthM;

  if (yawRad !== undefined) {
    emitRotatedBox(trimBuf, f, cu, cw, yawRad, -0.62, -0.44, -0.20, 0.20, bury, legH, C_STONE_DARK, baseY, false);
    emitRotatedBox(trimBuf, f, cu, cw, yawRad, 0.44, 0.62, -0.20, 0.20, bury, legH, C_STONE_DARK, baseY, false);
    emitRotatedBox(trimBuf, f, cu, cw, yawRad, -halfLen, halfLen, -halfDep, halfDep, legH, legH + slabH, C_STONE_WARM, baseY, true);
    return;
  }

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

/** Circular concrete tree ring (`alcorque`) with a lush green turf disc seated flush on the sloping plaza. */
function emitTreeRing(
  f: ParqueFrame,
  trimBuf: ArchLayerBuffer,
  cu: number,
  cw: number,
  radius: number = PLAZA_ASSET_SPECS.treeRing.defaultRadiusM,
  heightM: number = PLAZA_ASSET_SPECS.treeRing.heightM,
  minUphillShowM = 0.14,
  withCinta = radius >= 1.32
): void {
  const { baseY, topY, minGroundY } = resolveParqueTreeRingElevation(
    f.sampleY,
    cu,
    cw,
    radius,
    heightM,
    minUphillShowM
  );
  const buryRel = minGroundY - baseY - PLAZA_ASSET_SPECS.treeRing.grounding.buryDepthM;
  const segs = 16;
  const innerR = Math.max(0.28, radius * 0.80);
  emitPolygonDrum(trimBuf, f, cu, cw, segs, radius, radius, buryRel, heightM - 0.02, C_STONE_LIGHT, C_STONE_WARM, true, baseY, 0, C_STONE_WARM);
  emitPolygonDrum(trimBuf, f, cu, cw, segs, innerR, innerR, heightM - 0.06, heightM, C_SOIL_DARK, C_GRASS_RICH, true, baseY, 0, C_GRASS_RICH);
  if (withCinta) {
    // Subtle variegated cinta grass skirt around the base of each signature pool-ring palm
    emitVariegatedCintaClump(trimBuf, f, cu - radius * 0.45, cw + radius * 0.32, 0.92, topY);
    emitVariegatedCintaClump(trimBuf, f, cu + radius * 0.42, cw - radius * 0.30, 0.88, topY);
  }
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
  const buryRel = -PLAZA_ASSET_SPECS.monument.grounding.buryDepthM;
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
  const bury = -PLAZA_ASSET_SPECS.terraceDeck.grounding.buryDepthM;
  const fenceH = PLAZA_ASSET_SPECS.terraceDeck.fenceHeightM;
  for (const t of PARQUE_EAST_TERRACES) {
    const baseY = f.sampleY(t.sampleU, t.sampleW);
    const h = t.heightM;
    emitBox(wallsBuf, f, t.u0, t.u1, bury, h - 0.06, t.w0, t.w1, C_STONE_LIGHT, { baseY, top: false });
    emitBox(trimBuf, f, t.u0, t.u1, h - 0.06, h, t.w0, t.w1, C_PLAZA_TILE, { baseY });
    emitFenceRun(trimBuf, f, t.u1 - 0.15, t.w0 + 0.15, t.u1 - 0.15, t.w1 - 0.15, h, fenceH, C_IRON_BLACK, baseY);
    emitFenceRun(trimBuf, f, t.u0 + 0.15, t.fenceW, t.u1 - 0.15, t.fenceW, h, fenceH, C_IRON_BLACK, baseY);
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
  for (const p of PARQUE_RAISED_PLANTERS) {
    emitRaisedPlanter(f, wallsBuf, trimBuf, p.u0, p.u1, p.w0, p.w1, p.wallHeightM);
  }

  // 4) Circular green alcorques for pool-ring palms and all tall trees standing on pavement
  for (const tr of PARQUE_TREE_RINGS) {
    emitTreeRing(f, trimBuf, tr.u, tr.w, tr.radius);
  }

  // 4b) Low circular green beds for non-blocking perimeter shrubs standing on pavement
  for (const sr of PARQUE_SHRUB_RINGS) {
    emitTreeRing(f, trimBuf, sr.u, sr.w, sr.radius, sr.heightM, 0.06, false);
  }

  // (Perimeter & planter shrubs now rendered via real TreeSystem `arbusto` instances in PARQUE_PRINCIPAL_TREES)

  // 5) Modern concrete park benches lining axial walkways & perimeter
  for (const b of PARQUE_BENCHES) {
    emitConcreteBench(f, trimBuf, b.u, b.w, b.alongU, b.yawRad);
  }

  // 6) Two monumental corner bronze busts
  for (const m of PARQUE_MONUMENTS) {
    emitMonument(f, wallsBuf, trimBuf, m.u, m.w, m.style);
  }

  // 7) Raised east-corner terraces with black wrought-iron fencing
  emitEastCornerTerraces(f, wallsBuf, trimBuf);

  // Park lanterns (`PARQUE_PRINCIPAL_LAMPS`) are emitted as functional `ornamental` streetlamps
  // in `propsAndBuildings.ts` so they get real emissive glass, light cones, SpotLights & lightmaps.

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
  const y0 = resolveCentralGazeboBaseY(f);

  // Blue pool basin ring silhouette
  emitFastOctagonalDrum(buf, f, 0, 0, 7.45, 7.45, -1.8, 0.44, C_STONE_LIGHT, C_POOL_BLUE_TILE, true, y0);
  // Central gazebo silhouette (white podium + red balustrade/columns + terracotta scalloped roof & dome)
  emitFastOctagonalDrum(buf, f, 0, 0, 4.22, 4.18, 0.44, 1.06, C_PODIUM_WHITE, C_STONE_LIGHT, true, y0);
  emitFastOctagonalDrum(buf, f, 0, 0, 3.55, 3.55, 1.06, 4.18, C_BALUSTRADE_RED, C_WOOD_DARK, true, y0);
  emitFastOctagonalDrum(buf, f, 0, 0, 4.92, 1.24, 4.18, 6.16, C_KIOSK_ROOF_RED, C_KIOSK_ROOF_RED_ALT, true, y0);
  emitFastOctagonalDrum(buf, f, 0, 0, 1.32, 0.14, 6.16, 7.48, C_KIOSK_ROOF_RED, C_KIOSK_ROOF_RED_ALT, true, y0);

  // Two west-side green-roofed mini-kiosks
  for (const k of PARQUE_SIDE_KIOSKS) {
    const { baseY: ky, minY } = resolveSideKioskBaseY(f, k.u, k.w, k.radius);
    const kBury = Math.min(-0.8, minY - ky - 0.45);
    emitFastOctagonalDrum(buf, f, k.u, k.w, k.radius * 0.86, k.radius * 0.86, kBury, 0.76, C_STONE_LIGHT, C_STONE_DARK, true, ky);
    emitFastOctagonalDrum(buf, f, k.u, k.w, k.radius * 1.20, 0.06, 1.62, 2.38, C_ROOF_GREEN, C_ROOF_GREEN_ALT, true, ky);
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
