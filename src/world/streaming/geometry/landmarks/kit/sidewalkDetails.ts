import type { ArchLayerBuffer } from '../../../../../game3d/buildingArchitecture';
import {
  emitBox,
  pushArchQuad,
  pushArchTri,
  toWorld,
  toWorldDir,
  type LandmarkLocalFrame,
  type RGB,
  type Vec3,
} from './core';

/**
 * Reusable sidewalk & plaza micro-architecture details:
 * bollards, urban planters, trash bins, storm drain grates, manhole covers,
 * tactile warning strips, curb ramps, and decorative curb edge bands.
 *
 * NOTE: Catalog & builders only — not auto-placed anywhere on the map yet.
 */

const C_BOL_DARK: RGB = [0.16, 0.17, 0.20];
const C_BOL_REFLECT: RGB = [0.95, 0.78, 0.14];
const C_TACTILE_YELLOW: RGB = [0.92, 0.74, 0.12];
const C_IRON_GRATE: RGB = [0.19, 0.20, 0.22];
const C_CONCRETE_PLANTER: RGB = [0.68, 0.66, 0.62];
const C_SOIL_DARK: RGB = [0.22, 0.16, 0.11];

/** Emits a protective urban sidewalk bollard (`bolardo`) with optional reflective collar. */
export function emitBollard(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  cu: number,
  yBot: number,
  cw: number,
  height = 0.88,
  col: RGB = C_BOL_DARK,
  bandCol: RGB = C_BOL_REFLECT,
  baseY = f.floorY
): void {
  emitBox(buf, f, cu - 0.10, cu + 0.10, yBot, yBot + 0.08, cw - 0.10, cw + 0.10, col, { baseY, top: false });
  emitBox(buf, f, cu - 0.075, cu + 0.075, yBot + 0.08, yBot + height - 0.16, cw - 0.075, cw + 0.075, col, { baseY });
  emitBox(buf, f, cu - 0.078, cu + 0.078, yBot + height - 0.16, yBot + height - 0.08, cw - 0.078, cw + 0.078, bandCol, { baseY });
  emitBox(buf, f, cu - 0.072, cu + 0.072, yBot + height - 0.08, yBot + height, cw - 0.072, cw + 0.072, col, { baseY });
}

/** Emits a concrete sidewalk/plaza planter box (`matera`) with recessed soil bed. */
export function emitPlanterBox(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u0: number,
  u1: number,
  yBot: number,
  height: number,
  w0: number,
  w1: number,
  wallCol: RGB = C_CONCRETE_PLANTER,
  soilCol: RGB = C_SOIL_DARK,
  baseY = f.floorY
): void {
  const wallT = Math.min(0.12, (u1 - u0) * 0.4, (w1 - w0) * 0.4);
  const lipH = 0.09;
  const lip = 0.03;
  const rimBot = yBot + height - lipH;
  const rimTop = yBot + height;
  emitBox(buf, f, u0, u1, yBot, rimBot, w0, w1, wallCol, { baseY, top: false });
  // 4-sided hollow coping rim leaving the central soil bed open and visible
  emitBox(buf, f, u0 - lip, u1 + lip, rimBot, rimTop, w0 - lip, w0 + wallT, wallCol, { baseY });
  emitBox(buf, f, u0 - lip, u1 + lip, rimBot, rimTop, w1 - wallT, w1 + lip, wallCol, { baseY });
  emitBox(buf, f, u0 - lip, u0 + wallT, rimBot, rimTop, w0 + wallT, w1 - wallT, wallCol, { baseY });
  emitBox(buf, f, u1 - wallT, u1 + lip, rimBot, rimTop, w0 + wallT, w1 - wallT, wallCol, { baseY });
  // Soil plane recessed slightly below outer coping rim
  const nUp: Vec3 = { x: 0, y: 1, z: 0 };
  const s0 = toWorld(f, u0 + wallT, yBot + height - 0.05, w1 - wallT, baseY);
  const s1 = toWorld(f, u1 - wallT, yBot + height - 0.05, w1 - wallT, baseY);
  const s2 = toWorld(f, u1 - wallT, yBot + height - 0.05, w0 + wallT, baseY);
  const s3 = toWorld(f, u0 + wallT, yBot + height - 0.05, w0 + wallT, baseY);
  pushArchQuad(buf, s0, s1, s2, s3, nUp, 0, 0, 1, 1, soilCol);
}

/** Emits a grounded municipal pedestal trash bin (`caneca pública`). */
export function emitTrashBin(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  cu: number,
  yBot: number,
  cw: number,
  bodyCol: RGB = [0.22, 0.28, 0.34],
  frameCol: RGB = C_IRON_GRATE,
  baseY = f.floorY
): void {
  emitBox(buf, f, cu - 0.04, cu + 0.04, yBot, yBot + 0.42, cw - 0.04, cw + 0.04, frameCol, { baseY, top: false });
  emitBox(buf, f, cu - 0.20, cu + 0.20, yBot + 0.36, yBot + 0.94, cw - 0.16, cw + 0.16, bodyCol, { baseY });
  // Hooded rain cap
  emitBox(buf, f, cu - 0.22, cu + 0.22, yBot + 0.94, yBot + 1.02, cw - 0.18, cw + 0.18, frameCol, { baseY });
}

/** Emits a flush cast-iron storm drain grate (`sumidero`) next to a curb gutter. */
export function emitStormGrate(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u0: number,
  u1: number,
  ySurf: number,
  w0: number,
  w1: number,
  frameCol: RGB = C_IRON_GRATE,
  slotCol: RGB = [0.06, 0.06, 0.07],
  baseY = f.floorY
): void {
  const nUp: Vec3 = { x: 0, y: 1, z: 0 };
  const yTop = ySurf + 0.015;
  const f0 = toWorld(f, u0, yTop, w1, baseY);
  const f1 = toWorld(f, u1, yTop, w1, baseY);
  const b1 = toWorld(f, u1, yTop, w0, baseY);
  const b0 = toWorld(f, u0, yTop, w0, baseY);
  pushArchQuad(buf, f0, f1, b1, b0, nUp, 0, 0, 1, 1, frameCol);
  const slots = 4;
  for (let i = 0; i < slots; i++) {
    const su0 = u0 + ((u1 - u0) * (i + 0.18)) / slots;
    const su1 = u0 + ((u1 - u0) * (i + 0.78)) / slots;
    const p0 = toWorld(f, su0, yTop + 0.005, w1 - 0.06, baseY);
    const p1 = toWorld(f, su1, yTop + 0.005, w1 - 0.06, baseY);
    const p2 = toWorld(f, su1, yTop + 0.005, w0 + 0.06, baseY);
    const p3 = toWorld(f, su0, yTop + 0.005, w0 + 0.06, baseY);
    pushArchQuad(buf, p0, p1, p2, p3, nUp, 0, 0, 1, 1, slotCol);
  }
}

/** Emits a circular cast-iron manhole cover (`tapa de alcantarilla`) flush on road or sidewalk. */
export function emitManholeCover(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  cu: number,
  ySurf: number,
  cw: number,
  radius = 0.36,
  rimCol: RGB = [0.24, 0.25, 0.27],
  lidCol: RGB = [0.30, 0.31, 0.33],
  baseY = f.floorY
): void {
  const nUp: Vec3 = { x: 0, y: 1, z: 0 };
  const segs = 10;
  const center = toWorld(f, cu, ySurf + 0.018, cw, baseY);
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const rOuter = radius;
    const rInner = radius * 0.84;
    const o0 = toWorld(f, cu + Math.cos(a0) * rOuter, ySurf + 0.014, cw + Math.sin(a0) * rOuter, baseY);
    const o1 = toWorld(f, cu + Math.cos(a1) * rOuter, ySurf + 0.014, cw + Math.sin(a1) * rOuter, baseY);
    const i1 = toWorld(f, cu + Math.cos(a1) * rInner, ySurf + 0.018, cw + Math.sin(a1) * rInner, baseY);
    const i0 = toWorld(f, cu + Math.cos(a0) * rInner, ySurf + 0.018, cw + Math.sin(a0) * rInner, baseY);
    pushArchQuad(buf, o0, o1, i1, i0, nUp, 0, 0, 1, 1, rimCol);
    pushArchTri(buf, i0, i1, center, nUp, 0, 0, 1, 0, 0.5, 1, lidCol);
  }
}

/** Emits a high-visibility yellow tactile paving warning strip (`franja podotáctil`). */
export function emitTactileStrip(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u0: number,
  u1: number,
  ySurf: number,
  w0: number,
  w1: number,
  col: RGB = C_TACTILE_YELLOW,
  ribCol: RGB = [0.76, 0.58, 0.08],
  baseY = f.floorY
): void {
  const nUp: Vec3 = { x: 0, y: 1, z: 0 };
  const yTop = ySurf + 0.016;
  pushArchQuad(
    buf,
    toWorld(f, u0, yTop, w1, baseY),
    toWorld(f, u1, yTop, w1, baseY),
    toWorld(f, u1, yTop, w0, baseY),
    toWorld(f, u0, yTop, w0, baseY),
    nUp,
    0,
    0,
    2,
    1,
    col
  );
  const segs = Math.max(2, Math.round(Math.abs(u1 - u0) / 0.28));
  for (let i = 0; i < segs; i++) {
    const ru = u0 + ((u1 - u0) * (i + 0.5)) / segs;
    pushArchQuad(
      buf,
      toWorld(f, ru - 0.03, yTop + 0.008, w1 - 0.04, baseY),
      toWorld(f, ru + 0.03, yTop + 0.008, w1 - 0.04, baseY),
      toWorld(f, ru + 0.03, yTop + 0.008, w0 + 0.04, baseY),
      toWorld(f, ru - 0.03, yTop + 0.008, w0 + 0.04, baseY),
      nUp,
      0,
      0,
      1,
      1,
      ribCol
    );
  }
}

/** Emits a sloped sidewalk curb ramp (`rebaje peatonal`) connecting `yHigh` (`w0`) to `yLow` (`w1`). */
export function emitCurbRamp(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u0: number,
  u1: number,
  yHigh: number,
  yLow: number,
  w0: number,
  w1: number,
  slabCol: RGB = C_CONCRETE_PLANTER,
  sideCol: RGB = [0.54, 0.52, 0.49],
  baseY = f.floorY
): void {
  const nSlope = toWorldDir(f, 0, Math.max(0.01, w1 - w0), Math.max(0.01, yHigh - yLow));
  pushArchQuad(
    buf,
    toWorld(f, u0, yLow, w1, baseY),
    toWorld(f, u1, yLow, w1, baseY),
    toWorld(f, u1, yHigh, w0, baseY),
    toWorld(f, u0, yHigh, w0, baseY),
    nSlope,
    0,
    0,
    1,
    1,
    slabCol
  );
  // Subtle left & right cheek wedges
  const nLeft = toWorldDir(f, -1, 0, 0);
  const nRight = toWorldDir(f, 1, 0, 0);
  pushArchTri(
    buf,
    toWorld(f, u0, yLow, w1, baseY),
    toWorld(f, u0, yHigh, w0, baseY),
    toWorld(f, u0, yLow, w0, baseY),
    nLeft,
    0,
    0,
    1,
    1,
    1,
    0,
    sideCol
  );
  pushArchTri(
    buf,
    toWorld(f, u1, yLow, w0, baseY),
    toWorld(f, u1, yHigh, w0, baseY),
    toWorld(f, u1, yLow, w1, baseY),
    nRight,
    0,
    0,
    0,
    1,
    1,
    0,
    sideCol
  );
  // Back vertical face (w0) and bottom face closing the wedge
  pushArchQuad(
    buf,
    toWorld(f, u1, yLow, w0, baseY),
    toWorld(f, u0, yLow, w0, baseY),
    toWorld(f, u0, yHigh, w0, baseY),
    toWorld(f, u1, yHigh, w0, baseY),
    toWorldDir(f, 0, 0, -1),
    0, 0, 1, 1,
    sideCol
  );
  pushArchQuad(
    buf,
    toWorld(f, u0, yLow, w0, baseY),
    toWorld(f, u1, yLow, w0, baseY),
    toWorld(f, u1, yLow, w1, baseY),
    toWorld(f, u0, yLow, w1, baseY),
    { x: 0, y: -1, z: 0 },
    0, 0, 1, 1,
    sideCol
  );
}

export interface SlopeAdaptedStairSpec {
  /** Travel direction along local `w` (`+1` south / `-1` north). */
  sgn: 1 | -1;
  /** Clear stair tread half-width along local `u` (meters). */
  halfWidthU: number;
  /** Width of each flanking masonry cheek wall / stringer (`zanca`) (meters). */
  cheekWidthM: number;
  /** Local `w` where the top landing ends and the first descending riser begins. */
  wStart: number;
  /** Top landing elevation relative to `baseY` (meters). */
  yTopRel: number;
  /** Horizontal tread depth per step (meters). */
  treadDepthM: number;
  /** Maximum comfortable riser height (meters). */
  maxRiserM?: number;
  /** Minimum comfortable riser height (meters). */
  minRiserM?: number;
  /** Height of the cheek wall coping above the stair nosing line (meters). */
  cheekRailAboveStepM?: number;
  /** Minimum step count (default 2). */
  minSteps?: number;
  /** Maximum step count (default 10). */
  maxSteps?: number;
  /** Downward burial margin below the lowest sampled ground point (meters). */
  buryDepthM?: number;
  /** Rendered ground/paver vertical offset above raw terrain grid (e.g. `0.055` for plazas). */
  surfaceOffsetM?: number;
  /** Clearance above the highest rendered paver point when a cross-slope apron is emitted. */
  highSideClearanceM?: number;
  /** Cross-slope delta (m) above which a ruled transition apron avoids diagonal step clipping. */
  apronCrossSlopeThresholdM?: number;
  /** Reference world-Y elevation of the landmark frame. */
  baseY: number;
}

export interface SolvedSlopeStairFlight {
  sgn: 1 | -1;
  halfWidthU: number;
  cheekWidthM: number;
  wStart: number;
  /** Local `w` of the outer bottom edge of the last uniform horizontal step. */
  wFoot: number;
  /** Outer local `w` extent including the transition apron when present (equals `wFoot` otherwise). */
  wEnd: number;
  yTopRel: number;
  /** Top elevation of the last uniform horizontal step relative to `baseY`. */
  yFootRel: number;
  /** Highest rendered ground elevation relative to `baseY` sampled at `wFoot`/`wEnd`. */
  yHighFootRel: number;
  /** Lowest rendered ground elevation relative to `baseY` sampled at `wFoot`. */
  yLowFootRel: number;
  /** Cross-slope height delta across the full stair+cheek width at `wFoot` (meters). */
  crossSlopeM: number;
  /** Deepest safe buried Y relative to `baseY`. */
  buryRel: number;
  stepCount: number;
  riserH: number;
  treadDepthM: number;
  cheekTopStartRel: number;
  cheekTopFootRel: number;
  /** True when cross-slope requires a ruled transition apron flush to the sloping pavers. */
  hasApron: boolean;
  /** Local `w` of the front lip of the transition apron (equals `wFoot` when `hasApron` is false). */
  wApron: number;
  /** Back edge top Y of the transition apron relative to `baseY` (right under the last step nosing). */
  apronBackRel: number;
  /** Sampled front edge top Y values relative to `baseY` evenly spaced across `[-halfWidthU, +halfWidthU]`. */
  apronEndSamplesRel: number[];
}

const APRON_SUBDIVS = 4;

/** Returns the outer `w` extent of a stair flight including its transition apron (if any). */
export function getSlopeStairOuterExtentW(flight: SolvedSlopeStairFlight): number {
  return flight.hasApron ? flight.wApron : flight.wFoot;
}

/**
 * Pure-math fixed-point solver for a stair flight descending from a horizontal landing onto
 * arbitrarily sloped terrain (longitudinal + cross-slope).
 *
 * When the ground has significant cross-slope (`> apronCrossSlopeThresholdM`), the uniform steps
 * stop strictly ABOVE the highest rendered paver corner across the width (eliminating diagonal
 * clipping through the bottom tread), and a ruled masonry transition apron connects cleanly from
 * the last step down to the exact sloping paver surface across the full width between the piers.
 */
export function resolveSlopeAdaptedStairFlight(
  sampleGroundY: (u: number, w: number) => number,
  spec: SlopeAdaptedStairSpec
): SolvedSlopeStairFlight {
  const {
    sgn,
    halfWidthU,
    cheekWidthM,
    wStart,
    yTopRel,
    treadDepthM,
    maxRiserM = 0.18,
    minRiserM = 0.13,
    cheekRailAboveStepM = 0.16,
    minSteps = 2,
    maxSteps = 10,
    buryDepthM = 0.85,
    surfaceOffsetM = 0.055,
    highSideClearanceM = 0.05,
    apronCrossSlopeThresholdM = 0.04,
    baseY,
  } = spec;

  const sampleSurfY = (u: number, w: number): number => sampleGroundY(u, w) + surfaceOffsetM;

  const sampleSpanMinMax = (w: number): { minY: number; maxY: number } => {
    const outerU = halfWidthU + cheekWidthM;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const u of [-outerU, -halfWidthU * 0.5, 0, halfWidthU * 0.5, outerU]) {
      const sy = sampleSurfY(u, w);
      if (sy < minY) minY = sy;
      if (sy > maxY) maxY = sy;
    }
    return { minY, maxY };
  };

  // Fixed-point iteration against the TRUE rendered paver height at the stair foot.
  // On cross-sloped plazas, terminate uniform steps above the HIGH corner (`maxY`) so zero
  // steps ever get sliced diagonally by the sloping brick pavers.
  let stepCount = minSteps;
  let footMinY = sampleSpanMinMax(wStart).minY;
  let footMaxY = sampleSpanMinMax(wStart).maxY;
  let crossSlopeM = footMaxY - footMinY;
  let useApron = false;
  for (let iter = 0; iter < 5; iter++) {
    const probeW = wStart + sgn * stepCount * treadDepthM;
    const span = sampleSpanMinMax(probeW);
    footMinY = span.minY;
    footMaxY = span.maxY;
    crossSlopeM = footMaxY - footMinY;
    useApron = crossSlopeM > apronCrossSlopeThresholdM;
    const targetGroundY = useApron ? footMaxY + highSideClearanceM : footMinY;
    const dropM = Math.max(0.20, baseY + yTopRel - targetGroundY);
    const nextSteps = Math.max(minSteps, Math.min(maxSteps, Math.ceil(dropM / maxRiserM)));
    if (nextSteps === stepCount) break;
    stepCount = nextSteps;
  }

  const wFoot = wStart + sgn * stepCount * treadDepthM;
  const topSpan = sampleSpanMinMax(wStart);
  const midSpan = sampleSpanMinMax(wStart + sgn * stepCount * treadDepthM * 0.5);
  const footSpan = sampleSpanMinMax(wFoot);
  footMinY = footSpan.minY;
  footMaxY = footSpan.maxY;
  crossSlopeM = footMaxY - footMinY;
  useApron = crossSlopeM > apronCrossSlopeThresholdM;

  // On cross-slopes, also check the apron front edge so the last uniform step clears BOTH
  // `wFoot` and `wApron` high corners cleanly.
  let wApron = wFoot;
  let apronSpan = footSpan;
  if (useApron) {
    const estApronDepth = Math.max(0.42, Math.min(0.90, (crossSlopeM + highSideClearanceM) * 3.0));
    wApron = wFoot + sgn * estApronDepth;
    apronSpan = sampleSpanMinMax(wApron);
    const highestY = Math.max(footMaxY, apronSpan.maxY);
    const dropToHigh = Math.max(0.20, baseY + yTopRel - (highestY + highSideClearanceM));
    const refinedSteps = Math.max(minSteps, Math.min(maxSteps, Math.ceil(dropToHigh / maxRiserM)));
    if (refinedSteps !== stepCount) {
      stepCount = refinedSteps;
    }
  }

  const finalWFoot = wStart + sgn * stepCount * treadDepthM;
  const finalFootSpan = sampleSpanMinMax(finalWFoot);
  footMinY = finalFootSpan.minY;
  footMaxY = finalFootSpan.maxY;
  crossSlopeM = footMaxY - footMinY;
  useApron = crossSlopeM > apronCrossSlopeThresholdM;

  if (useApron) {
    const finalApronDepth = Math.max(0.42, Math.min(0.90, (crossSlopeM + highSideClearanceM) * 3.0));
    wApron = finalWFoot + sgn * finalApronDepth;
    apronSpan = sampleSpanMinMax(wApron);
  } else {
    wApron = finalWFoot;
    apronSpan = finalFootSpan;
  }

  const wEnd = useApron ? wApron : finalWFoot;
  const minAllY = Math.min(topSpan.minY, midSpan.minY, finalFootSpan.minY, apronSpan.minY);
  const maxEndY = Math.max(finalFootSpan.maxY, apronSpan.maxY);

  // Set last uniform step top cleanly above the highest paver corner when using an apron
  const targetBottomY = useApron ? maxEndY + highSideClearanceM : finalFootSpan.minY;
  const rawDrop = Math.max(0.20, baseY + yTopRel - targetBottomY);
  const riserH = Math.max(minRiserM * 0.85, rawDrop / stepCount);
  const yFootRel = yTopRel - riserH * stepCount;
  const yHighFootRel = maxEndY - baseY;
  const yLowFootRel = Math.min(finalFootSpan.minY, apronSpan.minY) - baseY;
  const buryRel = Math.min(-0.85, minAllY - baseY - buryDepthM);

  // Ruled transition apron tucked right under the last step's nosing down to the exact paver surface
  const apronBackRel = yFootRel - Math.min(0.014, highSideClearanceM * 0.35);
  const apronEndSamplesRel: number[] = [];
  if (useApron) {
    for (let i = 0; i <= APRON_SUBDIVS; i++) {
      const t = i / APRON_SUBDIVS;
      const u = -halfWidthU + t * (2 * halfWidthU);
      // Lift slightly proud (+1.5 cm) of the brick pavers so paver triangles never poke through
      const frontY = sampleSurfY(u, wApron) - baseY + 0.015;
      apronEndSamplesRel.push(Math.min(apronBackRel, frontY));
    }
  }

  // Side cheek wall top slopes cleanly along the stair rake from bridge parapet down to the outer pier
  const cheekTopStartRel = yTopRel + cheekRailAboveStepM;
  const cheekTopFootRel = Math.max(yFootRel + 0.14, yHighFootRel + 0.12);

  return {
    sgn,
    halfWidthU,
    cheekWidthM,
    wStart,
    wFoot: finalWFoot,
    wEnd,
    yTopRel,
    yFootRel,
    yHighFootRel,
    yLowFootRel,
    crossSlopeM,
    buryRel,
    stepCount,
    riserH,
    treadDepthM,
    cheekTopStartRel,
    cheekTopFootRel,
    hasApron: useApron,
    wApron,
    apronBackRel,
    apronEndSamplesRel,
  };
}

/**
 * Emits a slope-adapted stone stair flight with:
 * - Uniform horizontal treads strictly clearing the highest paver corner on cross-slopes
 * - Darker contrasting vertical risers buried deep below the lowest ground point
 * - Optional ruled stone transition apron flush to the sloping brick pavers (zero diagonal clipping)
 * - Full-length flanking concrete cheek walls (`zancas`) framing stairs and apron all the way to `wEnd`
 */
export function emitSlopeAdaptedStairFlight(
  buf: ArchLayerBuffer,
  riserBuf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  flight: SolvedSlopeStairFlight,
  treadCol: RGB,
  riserCol: RGB,
  cheekCol: RGB,
  baseY = f.floorY
): void {
  const {
    sgn,
    halfWidthU,
    cheekWidthM,
    wStart,
    wFoot,
    wEnd,
    yTopRel,
    yFootRel,
    buryRel,
    stepCount,
    riserH,
    treadDepthM,
    cheekTopStartRel,
    cheekTopFootRel,
    hasApron,
    wApron,
    apronBackRel,
    apronEndSamplesRel,
  } = flight;

  const wMinAll = Math.min(wStart, wFoot);
  const wMaxAll = Math.max(wStart, wFoot);

  // 1) Solid continuous masonry under-core buried below the lowest ground point along the flight
  emitBox(
    riserBuf,
    f,
    -halfWidthU,
    halfWidthU,
    buryRel,
    Math.min(yFootRel, yTopRel - riserH * stepCount),
    wMinAll,
    wMaxAll,
    riserCol,
    { baseY, top: false }
  );

  // 2) Individual level steps with crisp contrasting risers and warm stone tread caps
  for (let st = 1; st <= stepCount; st++) {
    const syTop = yTopRel - st * riserH;
    const treadThickness = Math.min(0.05, riserH * 0.35);
    const wA = wStart + sgn * (st - 1) * treadDepthM;
    const wB = wStart + sgn * st * treadDepthM;
    const wLo = Math.min(wA, wB);
    const wHi = Math.max(wA, wB);
    // Solid riser block seated all the way down to `buryRel` (prevents any diagonal floating gap)
    emitBox(
      riserBuf,
      f,
      -halfWidthU,
      halfWidthU,
      buryRel,
      syTop - treadThickness,
      wLo,
      wHi,
      riserCol,
      { baseY, top: false }
    );
    // Slightly projecting sunlit tread cap so every step reads sharply
    emitBox(
      buf,
      f,
      -halfWidthU,
      halfWidthU,
      syTop - treadThickness,
      syTop,
      wLo - (sgn < 0 ? 0.015 : 0),
      wHi + (sgn > 0 ? 0.015 : 0),
      treadCol,
      { baseY }
    );
  }

  // 3) Ruled masonry transition apron on cross-sloped plazas so the brick pavers NEVER cut diagonally
  //    across any horizontal step tread and zero gap appears on the downhill side.
  const nFront = toWorldDir(f, 0, 0, sgn);
  const nBack = toWorldDir(f, 0, 0, -sgn);
  if (hasApron && apronEndSamplesRel.length === APRON_SUBDIVS + 1) {
    const apronDepth = Math.abs(wApron - wFoot) || 0.5;
    const uPad = 0.01;
    const wBack = wFoot - sgn * 0.01; // tuck slightly beneath the last step's projecting nosing
    for (let i = 0; i < APRON_SUBDIVS; i++) {
      const t0 = i / APRON_SUBDIVS;
      const t1 = (i + 1) / APRON_SUBDIVS;
      const uA = -halfWidthU + t0 * (2 * halfWidthU) - (i === 0 ? uPad : 0);
      const uB = -halfWidthU + t1 * (2 * halfWidthU) + (i === APRON_SUBDIVS - 1 ? uPad : 0);
      const yFA = apronEndSamplesRel[i];
      const yFB = apronEndSamplesRel[i + 1];
      const du = uB - uA || 1;
      const dyDu = yFB - yFA;
      const dyDw = sgn * ((0.5 * (yFA + yFB) - apronBackRel) / apronDepth);
      const nApron = toWorldDir(f, -dyDu / du, 1, -dyDw);

      // Sloped stone top face (upward winding for both sgn = +1 and sgn = -1)
      if (sgn > 0) {
        pushArchQuad(
          buf,
          toWorld(f, uA, apronBackRel, wBack, baseY),
          toWorld(f, uA, yFA, wApron, baseY),
          toWorld(f, uB, yFB, wApron, baseY),
          toWorld(f, uB, apronBackRel, wBack, baseY),
          nApron, t0, 0, t1, 1, treadCol
        );
        pushArchQuad(
          riserBuf,
          toWorld(f, uA, buryRel, wApron, baseY),
          toWorld(f, uB, buryRel, wApron, baseY),
          toWorld(f, uB, yFB, wApron, baseY),
          toWorld(f, uA, yFA, wApron, baseY),
          nFront, t0, 0, t1, 1, riserCol
        );
      } else {
        pushArchQuad(
          buf,
          toWorld(f, uA, yFA, wApron, baseY),
          toWorld(f, uA, apronBackRel, wBack, baseY),
          toWorld(f, uB, apronBackRel, wBack, baseY),
          toWorld(f, uB, yFB, wApron, baseY),
          nApron, t0, 0, t1, 1, treadCol
        );
        pushArchQuad(
          riserBuf,
          toWorld(f, uB, buryRel, wApron, baseY),
          toWorld(f, uA, buryRel, wApron, baseY),
          toWorld(f, uA, yFA, wApron, baseY),
          toWorld(f, uB, yFB, wApron, baseY),
          nFront, t0, 0, t1, 1, riserCol
        );
      }
    }
  }

  // 4) Sloped flanking masonry cheek walls (`zancas`) framing stairs AND apron all the way to `wEnd`
  const slopeDy = cheekTopStartRel - cheekTopFootRel;
  const slopeLen = Math.abs(wEnd - wStart) || 1;
  const nTop = toWorldDir(f, 0, slopeLen, sgn * slopeDy);
  for (const side of [-1, 1] as const) {
    const uInner = side * halfWidthU;
    const uOuter = side * (halfWidthU + cheekWidthM);
    const uLo = Math.min(uInner, uOuter);
    const uHi = Math.max(uInner, uOuter);
    const nLo = toWorldDir(f, -1, 0, 0);
    const nHi = toWorldDir(f, 1, 0, 0);

    // Outer & inner vertical cheek faces (trapezoid seated deeply down to `buryRel`)
    if (sgn > 0) {
      pushArchQuad(
        buf,
        toWorld(f, uLo, buryRel, wStart, baseY),
        toWorld(f, uLo, buryRel, wEnd, baseY),
        toWorld(f, uLo, cheekTopFootRel, wEnd, baseY),
        toWorld(f, uLo, cheekTopStartRel, wStart, baseY),
        nLo, 0, 0, 1, 1, cheekCol
      );
      pushArchQuad(
        buf,
        toWorld(f, uHi, buryRel, wEnd, baseY),
        toWorld(f, uHi, buryRel, wStart, baseY),
        toWorld(f, uHi, cheekTopStartRel, wStart, baseY),
        toWorld(f, uHi, cheekTopFootRel, wEnd, baseY),
        nHi, 0, 0, 1, 1, cheekCol
      );
      pushArchQuad(
        buf,
        toWorld(f, uLo, cheekTopStartRel, wStart, baseY),
        toWorld(f, uLo, cheekTopFootRel, wEnd, baseY),
        toWorld(f, uHi, cheekTopFootRel, wEnd, baseY),
        toWorld(f, uHi, cheekTopStartRel, wStart, baseY),
        nTop, 0, 0, 1, 1, treadCol
      );
      pushArchQuad(
        buf,
        toWorld(f, uLo, buryRel, wEnd, baseY),
        toWorld(f, uHi, buryRel, wEnd, baseY),
        toWorld(f, uHi, cheekTopFootRel, wEnd, baseY),
        toWorld(f, uLo, cheekTopFootRel, wEnd, baseY),
        nFront, 0, 0, 1, 1, cheekCol
      );
      pushArchQuad(
        buf,
        toWorld(f, uHi, buryRel, wStart, baseY),
        toWorld(f, uLo, buryRel, wStart, baseY),
        toWorld(f, uLo, cheekTopStartRel, wStart, baseY),
        toWorld(f, uHi, cheekTopStartRel, wStart, baseY),
        nBack, 0, 0, 1, 1, cheekCol
      );
    } else {
      pushArchQuad(
        buf,
        toWorld(f, uLo, buryRel, wEnd, baseY),
        toWorld(f, uLo, buryRel, wStart, baseY),
        toWorld(f, uLo, cheekTopStartRel, wStart, baseY),
        toWorld(f, uLo, cheekTopFootRel, wEnd, baseY),
        nLo, 0, 0, 1, 1, cheekCol
      );
      pushArchQuad(
        buf,
        toWorld(f, uHi, buryRel, wStart, baseY),
        toWorld(f, uHi, buryRel, wEnd, baseY),
        toWorld(f, uHi, cheekTopFootRel, wEnd, baseY),
        toWorld(f, uHi, cheekTopStartRel, wStart, baseY),
        nHi, 0, 0, 1, 1, cheekCol
      );
      pushArchQuad(
        buf,
        toWorld(f, uLo, cheekTopFootRel, wEnd, baseY),
        toWorld(f, uLo, cheekTopStartRel, wStart, baseY),
        toWorld(f, uHi, cheekTopStartRel, wStart, baseY),
        toWorld(f, uHi, cheekTopFootRel, wEnd, baseY),
        nTop, 0, 0, 1, 1, treadCol
      );
      pushArchQuad(
        buf,
        toWorld(f, uHi, buryRel, wEnd, baseY),
        toWorld(f, uLo, buryRel, wEnd, baseY),
        toWorld(f, uLo, cheekTopFootRel, wEnd, baseY),
        toWorld(f, uHi, cheekTopFootRel, wEnd, baseY),
        nFront, 0, 0, 1, 1, cheekCol
      );
      pushArchQuad(
        buf,
        toWorld(f, uLo, buryRel, wStart, baseY),
        toWorld(f, uHi, buryRel, wStart, baseY),
        toWorld(f, uHi, cheekTopStartRel, wStart, baseY),
        toWorld(f, uLo, cheekTopStartRel, wStart, baseY),
        nBack, 0, 0, 1, 1, cheekCol
      );
    }

    // Subtle flat top end-post pier at the foot of each cheek wall framing the apron cleanly
    emitBox(
      buf,
      f,
      uLo - 0.01,
      uHi + 0.01,
      buryRel,
      cheekTopFootRel + 0.03,
      wEnd - (sgn > 0 ? 0.14 : 0),
      wEnd + (sgn < 0 ? 0.14 : 0),
      treadCol,
      { baseY }
    );
  }
}
