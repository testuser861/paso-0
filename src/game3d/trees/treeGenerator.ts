import * as THREE from 'three';
import {
  SOLID_WOOD_ATLAS_SLOT,
  TREE_MODEL_COUNT,
  createSeededRng,
  getTreeModelMeta,
  type TreeSpeciesId,
  type TreeSpeciesParams,
} from './treeSpecies';
import { getFoliageAtlasUvRect, getWoodBarkUvRect, type WoodBarkVariant } from './treeTextures';

export interface RawTreeGeometryData {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  colors: Float32Array;
  windWeights: Float32Array;
  isLeaf: Float32Array;
  indices: Uint16Array;
  triCount: number;
  bboxMin: [number, number, number];
  bboxMax: [number, number, number];
  crownCenter: [number, number, number];
  crownRadius: number;
}

export interface GeneratedTreeModel {
  modelIndex: number;
  speciesId: TreeSpeciesId;
  displayName: string;
  variantIndex: number;
  seed: number;
  lod0: RawTreeGeometryData;
  lod1: RawTreeGeometryData;
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface BranchTip {
  pos: Vec3;
  dir: Vec3;
  level: number;
  radius: number;
}

type BarkStyleId = 'saman' | 'mango' | 'urapan' | 'guayacan' | 'shrub' | 'palm' | 'guadua';

interface TubeBarkOptions {
  uvMode?: WoodBarkVariant;
  uvSeam?: boolean;
  fluteLobes?: number;
  fluteAmp?: number;
  fluteFade?: number;
  fluteTwist?: number;
  flutePhase?: number;
  barkRidgeAmp?: number;
  barkRidgeFreq?: number;
  barkSeed?: number;
  barkStyle?: BarkStyleId;
  uvVRepeats?: number;
  collarDarken?: boolean;
  rootContactAo?: boolean;
}

interface RecordedTube {
  points: Vec3[];
  radii: number[];
  sides: number;
  baseColor: readonly [number, number, number];
  aoStart: number;
  aoEnd: number;
  windStart: number;
  windEnd: number;
  capEnd: boolean;
  level: number;
  barkOpts?: TubeBarkOptions;
}

interface RecordedLeafCard {
  cx: number;
  cy: number;
  cz: number;
  ux: number;
  uy: number;
  uz: number;
  vx: number;
  vy: number;
  vz: number;
  nx: number;
  ny: number;
  nz: number;
  halfW: number;
  halfH: number;
  uvRect: [number, number, number, number];
  r: number;
  g: number;
  b: number;
  windWeight: number;
}

interface FinalizeMetadata {
  yShift: number;
  crownCenter: [number, number, number];
  crownRadius: number;
  leafMinY: number;
  leafMaxY: number;
  bboxMin: [number, number, number];
  bboxMax: [number, number, number];
}

interface RecordedFrondArc {
  dirX: number;
  dirZ: number;
  sideX: number;
  sideZ: number;
  originX: number;
  originY: number;
  originZ: number;
  lift: number;
  droop: number;
  fLen: number;
  frondWidth: number;
  cr: number;
  cg: number;
  cb: number;
  uvRect: [number, number, number, number];
}

class TreeMeshBuilder {
  positions: number[] = [];
  normals: number[] = [];
  uvs: number[] = [];
  colors: number[] = [];
  windWeights: number[] = [];
  isLeaf: number[] = [];
  indices: number[] = [];
  recordedTubes: RecordedTube[] = [];
  recordedCards: RecordedLeafCard[] = [];
  recordedFronds: RecordedFrondArc[] = [];
  recordEnabled = false;
  lastFinalizeMeta: FinalizeMetadata | null = null;
  private readonly woodUv: [number, number, number, number];
  private readonly woodCenterU: number;
  private readonly woodCenterV: number;
  private readonly barkUvs: Record<WoodBarkVariant, [number, number, number, number]>;

  constructor(recordEnabled = false) {
    this.recordEnabled = recordEnabled;
    this.woodUv = getFoliageAtlasUvRect(SOLID_WOOD_ATLAS_SLOT);
    this.woodCenterU = (this.woodUv[0] + this.woodUv[2]) * 0.5;
    this.woodCenterV = (this.woodUv[1] + this.woodUv[3]) * 0.5;
    this.barkUvs = {
      broadleaf: getWoodBarkUvRect('broadleaf'),
      palm: getWoodBarkUvRect('palm'),
      smooth: getWoodBarkUvRect('smooth'),
    };
  }

  get vertexCount(): number {
    return this.positions.length / 3;
  }

  get triCount(): number {
    return this.indices.length / 3;
  }

  addVertex(
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    u: number,
    v: number,
    r: number,
    g: number,
    b: number,
    windWeight: number,
    leafFlag: number
  ): number {
    const idx = this.positions.length / 3;
    this.positions.push(px, py, pz);
    this.normals.push(nx, ny, nz);
    this.uvs.push(u, v);
    this.colors.push(r, g, b);
    this.windWeights.push(windWeight);
    this.isLeaf.push(leafFlag);
    return idx;
  }

  addTri(a: number, b: number, c: number): void {
    this.indices.push(a, b, c);
  }

  /**
   * Appends a curved, tapered tube along `points` with `radii` and `sides`.
   * Uses parallel-transport-style frames so tubes never twist or pinch,
   * and supports fluted root flares, bark ridge relief, finite-difference normals,
   * seamless bark UV wrapping, and species-aware bark mottling.
   */
  addTube(
    points: Vec3[],
    radii: number[],
    sides: number,
    baseColor: readonly [number, number, number],
    aoStart: number,
    aoEnd: number,
    windStart: number,
    windEnd: number,
    capEnd: boolean,
    ringMod?: (segIdx: number) => number,
    recordLevel = -1,
    barkOpts?: TubeBarkOptions
  ): void {
    if (points.length < 2 || sides < 3) return;
    if (this.recordEnabled && recordLevel >= 0) {
      this.recordedTubes.push({
        points: points.map((p) => ({ x: p.x, y: p.y, z: p.z })),
        radii: radii.slice(),
        sides,
        baseColor: [baseColor[0], baseColor[1], baseColor[2]],
        aoStart,
        aoEnd,
        windStart,
        windEnd,
        capEnd,
        level: recordLevel,
        barkOpts: barkOpts ? { ...barkOpts } : undefined,
      });
    }

    const uvMode: WoodBarkVariant = barkOpts?.uvMode ?? 'smooth';
    const uvRect = this.barkUvs[uvMode];
    const [u0, vBot, u1, vTop] = uvRect;
    const useSeam = Boolean(barkOpts?.uvSeam);
    const uvCols = useSeam ? sides + 1 : sides;
    const fluteLobes = barkOpts?.fluteLobes ?? 0;
    const fluteAmp = barkOpts?.fluteAmp ?? 0;
    const fluteFade = Math.max(0.08, barkOpts?.fluteFade ?? 0.58);
    const fluteTwist = barkOpts?.fluteTwist ?? 0;
    const flutePhase = barkOpts?.flutePhase ?? 0;
    const ridgeAmp = barkOpts?.barkRidgeAmp ?? 0;
    const ridgeFreq = barkOpts?.barkRidgeFreq ?? 7;
    const barkSeed = barkOpts?.barkSeed ?? 0;
    const barkStyle = barkOpts?.barkStyle;
    const collarDarken = Boolean(barkOpts?.collarDarken);
    const rootContactAo = Boolean(barkOpts?.rootContactAo);
    const hasRelief = (fluteLobes > 0 && fluteAmp > 0) || ridgeAmp > 0;

    // Surface radius modulation at (t, ang)
    const evalRadialFactor = (t: number, ang: number): { scale: number; fluteVal: number; ridgeVal: number } => {
      let scale = 1.0;
      let fluteVal = 0.0;
      let ridgeVal = 0.0;
      if (fluteLobes > 0 && fluteAmp > 0 && t < fluteFade) {
        const ft = 1 - t / fluteFade;
        const env = ft * ft;
        // Sharpen outward buttress crests slightly while rounding valleys organically
        const rawWave = Math.cos(fluteLobes * ang + flutePhase + t * fluteTwist);
        const lobed = rawWave >= 0 ? Math.pow(rawWave, 0.82) : -Math.pow(-rawWave, 1.25) * 0.72;
        fluteVal = rawWave * env;
        scale += fluteAmp * env * lobed;
      }
      if (ridgeAmp > 0) {
        ridgeVal =
          Math.sin(ridgeFreq * ang + t * 5.2 + barkSeed * 1.7) * 0.62 +
          Math.cos((ridgeFreq + 4) * ang - t * 3.8 + barkSeed * 2.9) * 0.38;
        scale += ridgeAmp * ridgeVal;
      }
      return { scale: Math.max(0.55, scale), fluteVal, ridgeVal };
    };

    const rings: number[][] = [];
    let prevAx = 1;
    let prevAy = 0;
    let prevAz = 0;

    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      const prev = points[Math.max(0, i - 1)];
      const next = points[Math.min(points.length - 1, i + 1)];
      let tx = next.x - prev.x;
      let ty = next.y - prev.y;
      let tz = next.z - prev.z;
      const tLen = Math.hypot(tx, ty, tz) || 1;
      tx /= tLen;
      ty /= tLen;
      tz /= tLen;

      let ax: number;
      let ay: number;
      let az: number;
      if (i === 0) {
        // Choose initial orthogonal reference perpendicular to first tangent
        const rx = 0;
        const ry = Math.abs(ty) > 0.92 ? 0 : 1;
        const rz = Math.abs(ty) > 0.92 ? 1 : 0;
        ax = ty * rz - tz * ry;
        ay = tz * rx - tx * rz;
        az = tx * ry - ty * rx;
      } else {
        // True parallel transport: Gram-Schmidt project previous sideA perpendicular to new tangent.
        // Keeping sideA (instead of cross-swapping to sideB) prevents the 180-degree bowtie/screw flip!
        const dot = prevAx * tx + prevAy * ty + prevAz * tz;
        ax = prevAx - tx * dot;
        ay = prevAy - ty * dot;
        az = prevAz - tz * dot;
      }
      let aLen = Math.hypot(ax, ay, az);
      if (aLen < 1e-4) {
        const fx = Math.abs(tx) < 0.9 ? 1 : 0;
        const fy = Math.abs(tx) < 0.9 ? 0 : 1;
        ax = -tz * fy;
        ay = tz * fx;
        az = tx * fy - ty * fx;
        aLen = Math.hypot(ax, ay, az) || 1;
      }
      ax /= aLen;
      ay /= aLen;
      az /= aLen;

      // Right-handed sideB = cross(tangent, sideA) guarantees outward triangle winding
      const bx = ty * az - tz * ay;
      const by = tz * ax - tx * az;
      const bz = tx * ay - ty * ax;

      prevAx = ax;
      prevAy = ay;
      prevAz = az;

      const t = i / (points.length - 1);
      const rMod = ringMod ? ringMod(i) : 1.0;
      const baseRad = Math.max(0.012, radii[i] * rMod);
      let ao = aoStart + (aoEnd - aoStart) * t;
      if (rootContactAo) {
        // Organic soil-contact darkening concentrated near the root collar without flattening mid-bole
        const rootShadow = 0.82 + 0.18 * Math.min(1, t / 0.22);
        ao *= rootShadow;
      }
      if (collarDarken && i === 0) {
        ao *= 0.90;
      }
      const ww = p.y <= 0.16 && i === 0 ? 0.0 : windStart + (windEnd - windStart) * t;
      const uvV = vBot + (vTop - vBot) * t;

      const ring: number[] = [];
      for (let s = 0; s < uvCols; s++) {
        const sWrap = s % sides;
        const ang = (sWrap / sides) * Math.PI * 2;
        const c = Math.cos(ang);
        const sn = Math.sin(ang);
        const radInfo = hasRelief ? evalRadialFactor(t, ang) : { scale: 1.0, fluteVal: 0.0, ridgeVal: 0.0 };
        const rad = Math.max(0.012, baseRad * radInfo.scale);

        // Radial direction in cross-section plane
        const rx = ax * c + bx * sn;
        const ry = ay * c + by * sn;
        const rz = az * c + bz * sn;

        // Compute organic normal tilted gently by flute slope only near root flare
        let nx = rx;
        let ny = ry;
        let nz = rz;
        if (hasRelief) {
          const eps = 0.08;
          const rPlus = evalRadialFactor(t, ang + eps).scale;
          const rMinus = evalRadialFactor(t, ang - eps).scale;
          const dRdAng = (rPlus - rMinus) / (2 * eps);
          const txPhi = -ax * sn + bx * c;
          const tyPhi = -ay * sn + by * c;
          const tzPhi = -az * sn + bz * c;
          const tilt = Math.max(-0.42, Math.min(0.42, -dRdAng * 0.36));
          nx = rx + txPhi * tilt;
          ny = ry + tyPhi * tilt;
          nz = rz + tzPhi * tilt;
          const nLen = Math.hypot(nx, ny, nz) || 1;
          nx /= nLen;
          ny /= nLen;
          nz /= nLen;
        }

        // Subtle deterministic vertex-color bark variation & root-crevice shading
        let cMul = ao;
        let warmShift = 0.0;
        if (barkStyle && barkStyle !== 'guadua' && barkStyle !== 'palm') {
          const furrowShade = 1.0 + radInfo.fluteVal * 0.10;
          const mottle =
            Math.sin(ang * 2 + t * 5.5 + barkSeed) * 0.03 +
            Math.cos(ang * 3 - t * 8.0 + barkSeed * 2.1) * 0.02;
          cMul *= furrowShade + mottle;
          if (barkStyle === 'urapan') {
            // Soft lighter ash-grey peeling-bark patches typical of urapán / eucalipto
            const patch = Math.sin(ang * 2.0 + t * 6.5 + barkSeed * 1.3) * Math.cos(ang * 2.0 - t * 4.5);
            if (t > 0.20 && patch > 0.20) {
              cMul *= 1.0 + (patch - 0.20) * 0.18;
              warmShift += 0.015;
            }
          } else if (barkStyle === 'saman') {
            if (t < 0.25 && radInfo.fluteVal < -0.1) {
              warmShift -= 0.012;
            }
          } else if (barkStyle === 'mango') {
            warmShift += t * 0.018 - 0.010;
          }
        }
        const cr = Math.max(0.05, Math.min(1, baseColor[0] * cMul + warmShift * 0.6));
        const cg = Math.max(0.05, Math.min(1, baseColor[1] * cMul + warmShift * 0.25));
        const cb = Math.max(0.05, Math.min(1, baseColor[2] * cMul - warmShift * 0.4));

        // Use seamless linear u when seam vertex is enabled; otherwise gently fold u inside cell
        const uFrac = useSeam
          ? s / sides
          : Math.abs((s / sides) * 2 - 1);
        const uvU = uvMode === 'smooth' && !useSeam ? this.woodCenterU : u0 + (u1 - u0) * uFrac;

        ring.push(
          this.addVertex(
            p.x + rx * rad,
            p.y + ry * rad,
            p.z + rz * rad,
            nx,
            ny,
            nz,
            uvU,
            uvV,
            cr,
            cg,
            cb,
            ww,
            0.0
          )
        );
      }
      rings.push(ring);
    }

    for (let i = 0; i < rings.length - 1; i++) {
      const r0 = rings[i];
      const r1 = rings[i + 1];
      for (let s = 0; s < sides; s++) {
        const sNext = useSeam ? s + 1 : (s + 1) % sides;
        this.addTri(r0[s], r0[sNext], r1[s]);
        this.addTri(r0[sNext], r1[sNext], r1[s]);
      }
    }

    if (capEnd && rings.length > 0) {
      const last = points[points.length - 1];
      const prev = points[points.length - 2];
      let nx = last.x - prev.x;
      let ny = last.y - prev.y;
      let nz = last.z - prev.z;
      const nLen = Math.hypot(nx, ny, nz) || 1;
      nx /= nLen;
      ny /= nLen;
      nz /= nLen;
      const topCenter = this.addVertex(
        last.x,
        last.y,
        last.z,
        nx,
        ny,
        nz,
        (u0 + u1) * 0.5,
        vTop,
        Math.min(1, baseColor[0] * aoEnd),
        Math.min(1, baseColor[1] * aoEnd),
        Math.min(1, baseColor[2] * aoEnd),
        windEnd,
        0.0
      );
      const lastRing = rings[rings.length - 1];
      for (let s = 0; s < sides; s++) {
        const sNext = useSeam ? s + 1 : (s + 1) % sides;
        this.addTri(lastRing[s], lastRing[sNext], topCenter);
      }
    }
  }

  /**
   * Adds a single oriented leaf card (quad = 2 triangles) with placeholder normal
   * that is later blended toward crown spherical normals in finalize().
   */
  addLeafQuad(
    cx: number,
    cy: number,
    cz: number,
    ux: number,
    uy: number,
    uz: number,
    vx: number,
    vy: number,
    vz: number,
    halfW: number,
    halfH: number,
    uvRect: [number, number, number, number],
    r: number,
    g: number,
    b: number,
    windWeight: number
  ): void {
    // Card normal = cross(U, V)
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    nx /= nLen;
    ny /= nLen;
    nz /= nLen;

    const [u0, v0, u1, v1] = uvRect;
    const p0x = cx - ux * halfW - vx * halfH;
    const p0y = cy - uy * halfW - vy * halfH;
    const p0z = cz - uz * halfW - vz * halfH;

    const p1x = cx + ux * halfW - vx * halfH;
    const p1y = cy + uy * halfW - vy * halfH;
    const p1z = cz + uz * halfW - vz * halfH;

    const p2x = cx + ux * halfW + vx * halfH;
    const p2y = cy + uy * halfW + vy * halfH;
    const p2z = cz + uz * halfW + vz * halfH;

    const p3x = cx - ux * halfW + vx * halfH;
    const p3y = cy - uy * halfW + vy * halfH;
    const p3z = cz - uz * halfW + vz * halfH;

    const a = this.addVertex(p0x, p0y, p0z, nx, ny, nz, u0, v0, r, g, b, windWeight, 1.0);
    const bb = this.addVertex(p1x, p1y, p1z, nx, ny, nz, u1, v0, r, g, b, windWeight, 1.0);
    const c = this.addVertex(p2x, p2y, p2z, nx, ny, nz, u1, v1, r, g, b, windWeight, 1.0);
    const d = this.addVertex(p3x, p3y, p3z, nx, ny, nz, u0, v1, r, g, b, windWeight, 1.0);
    this.addTri(a, bb, c);
    this.addTri(a, c, d);

    if (this.recordEnabled) {
      this.recordedCards.push({
        cx,
        cy,
        cz,
        ux,
        uy,
        uz,
        vx,
        vy,
        vz,
        nx,
        ny,
        nz,
        halfW,
        halfH,
        uvRect: [u0, v0, u1, v1],
        r,
        g,
        b,
        windWeight,
      });
    }
  }

  /**
   * Computes bounding box, crown center/radius, grounds min Y near 0,
   * blends leaf normals toward crown radial direction (factor 0.75),
   * and applies fake vertex AO darkening inside/under the crown.
   */
  finalize(override?: FinalizeMetadata): RawTreeGeometryData {
    const vCount = this.vertexCount;
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    let woodMinY = Infinity;

    for (let i = 0; i < vCount; i++) {
      const o = i * 3;
      const x = this.positions[o];
      const y = this.positions[o + 1];
      const z = this.positions[o + 2];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
      if (this.isLeaf[i] <= 0.5 && y < woodMinY) woodMinY = y;
    }

    if (!Number.isFinite(minY)) {
      minX = minY = minZ = 0;
      maxX = maxY = maxZ = 0;
      woodMinY = 0;
    }

    // Ground the tree using trunk/culm base so low-hanging leaves never lift the root off y = 0.
    // Derived LOD1 reuses LOD0's exact yShift so skeletons remain aligned to the millimeter.
    const groundRefY = Number.isFinite(woodMinY) ? woodMinY : minY;
    const yShift = override ? override.yShift : groundRefY < -0.1 || groundRefY > 0.05 ? -groundRefY : 0;
    if (yShift !== 0) {
      for (let i = 0; i < vCount; i++) {
        this.positions[i * 3 + 1] += yShift;
      }
      minY += yShift;
      maxY += yShift;
    }

    // Optional strict clamp to LOD0 bounding box for derived LOD1
    if (override) {
      const bMin = override.bboxMin;
      const bMax = override.bboxMax;
      minX = Infinity;
      minY = Infinity;
      minZ = Infinity;
      maxX = -Infinity;
      maxY = -Infinity;
      maxZ = -Infinity;
      for (let i = 0; i < vCount; i++) {
        const o = i * 3;
        let x = this.positions[o];
        let y = this.positions[o + 1];
        let z = this.positions[o + 2];
        if (x < bMin[0]) x = bMin[0];
        else if (x > bMax[0]) x = bMax[0];
        if (y < bMin[1]) y = bMin[1];
        else if (y > bMax[1]) y = bMax[1];
        if (z < bMin[2]) z = bMin[2];
        else if (z > bMax[2]) z = bMax[2];
        this.positions[o] = x;
        this.positions[o + 1] = y;
        this.positions[o + 2] = z;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
    }

    // Compute crown center from leaf vertices (or reuse LOD0's crown metadata)
    let ccx = 0;
    let ccy = 0;
    let ccz = 0;
    let leafVerts = 0;
    let leafMinY = Infinity;
    let leafMaxY = -Infinity;
    let crownRadius = 0.5;

    if (override) {
      ccx = override.crownCenter[0];
      ccy = override.crownCenter[1];
      ccz = override.crownCenter[2];
      crownRadius = override.crownRadius;
      leafMinY = override.leafMinY;
      leafMaxY = override.leafMaxY;
    } else {
      for (let i = 0; i < vCount; i++) {
        if (this.isLeaf[i] > 0.5) {
          const o = i * 3;
          const y = this.positions[o + 1];
          ccx += this.positions[o];
          ccy += y;
          ccz += this.positions[o + 2];
          if (y < leafMinY) leafMinY = y;
          if (y > leafMaxY) leafMaxY = y;
          leafVerts++;
        }
      }

      if (leafVerts > 0) {
        ccx /= leafVerts;
        ccy /= leafVerts;
        ccz /= leafVerts;
      } else {
        ccx = (minX + maxX) * 0.5;
        ccy = (minY + maxY) * 0.65;
        ccz = (minZ + maxZ) * 0.5;
        leafMinY = minY;
        leafMaxY = maxY;
      }

      for (let i = 0; i < vCount; i++) {
        if (this.isLeaf[i] > 0.5) {
          const o = i * 3;
          const dx = this.positions[o] - ccx;
          const dy = this.positions[o + 1] - ccy;
          const dz = this.positions[o + 2] - ccz;
          const d = Math.hypot(dx, dy, dz);
          if (d > crownRadius) crownRadius = d;
        }
      }
    }

    const leafHeightSpan = Math.max(0.5, leafMaxY - leafMinY);
    for (let i = 0; i < vCount; i++) {
      if (this.isLeaf[i] > 0.5) {
        const o = i * 3;
        const dx = this.positions[o] - ccx;
        const dy = this.positions[o + 1] - ccy;
        const dz = this.positions[o + 2] - ccz;
        const d = Math.hypot(dx, dy, dz) || 1;
        const rx = dx / d;
        const ry = dy / d;
        const rz = dz / d;

        // normalize(lerp(cardNormal, dirFromCrownCenter, 0.75))
        let nx = this.normals[o] * 0.25 + rx * 0.75;
        let ny = this.normals[o + 1] * 0.25 + ry * 0.75;
        let nz = this.normals[o + 2] * 0.25 + rz * 0.75;
        const nLen = Math.hypot(nx, ny, nz) || 1;
        this.normals[o] = nx / nLen;
        this.normals[o + 1] = ny / nLen;
        this.normals[o + 2] = nz / nLen;

        // Fake vertex AO: darker inside & at base of the crown
        const radialNorm = Math.min(1, d / crownRadius);
        const heightNorm = Math.max(0, Math.min(1, (this.positions[o + 1] - leafMinY) / leafHeightSpan));
        const ao = 0.48 + 0.30 * radialNorm + 0.28 * heightNorm;
        const aoClamped = Math.max(0.45, Math.min(1.06, ao));
        this.colors[o] = Math.min(1, this.colors[o] * aoClamped);
        this.colors[o + 1] = Math.min(1, this.colors[o + 1] * aoClamped);
        this.colors[o + 2] = Math.min(1, this.colors[o + 2] * aoClamped);
      }
    }

    this.lastFinalizeMeta = {
      yShift,
      crownCenter: [ccx, ccy, ccz],
      crownRadius,
      leafMinY,
      leafMaxY,
      bboxMin: [minX, minY, minZ],
      bboxMax: [maxX, maxY, maxZ],
    };

    return {
      positions: new Float32Array(this.positions),
      normals: new Float32Array(this.normals),
      uvs: new Float32Array(this.uvs),
      colors: new Float32Array(this.colors),
      windWeights: new Float32Array(this.windWeights),
      isLeaf: new Float32Array(this.isLeaf),
      indices: new Uint16Array(this.indices),
      triCount: this.indices.length / 3,
      bboxMin: [minX, minY, minZ],
      bboxMax: [maxX, maxY, maxZ],
      crownCenter: [ccx, ccy, ccz],
      crownRadius,
    };
  }
}

function normalizeVec3(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function buildOrthonormalBasis(dir: Vec3): { right: Vec3; forward: Vec3 } {
  const ref = Math.abs(dir.y) > 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
  const right = normalizeVec3({
    x: dir.y * ref.z - dir.z * ref.y,
    y: dir.z * ref.x - dir.x * ref.z,
    z: dir.x * ref.y - dir.y * ref.x,
  });
  const forward = normalizeVec3({
    x: dir.y * right.z - dir.z * right.y,
    y: dir.z * right.x - dir.x * right.z,
    z: dir.x * right.y - dir.y * right.x,
  });
  return { right, forward };
}

function makeCurvedBranchPoints(
  start: Vec3,
  dir: Vec3,
  length: number,
  segments: number,
  curvature: number,
  gravity: number,
  rng: () => number
): { points: Vec3[]; endDir: Vec3 } {
  const points: Vec3[] = [start];
  let curPos: Vec3 = { x: start.x, y: start.y, z: start.z };
  let curDir = normalizeVec3(dir);
  const segLen = length / segments;
  const bendYaw = rng() * Math.PI * 2;
  const bendX = Math.cos(bendYaw) * curvature;
  const bendZ = Math.sin(bendYaw) * curvature;

  for (let i = 1; i <= segments; i++) {
    const t = i / segments;
    curDir = normalizeVec3({
      x: curDir.x + (bendX * 0.45 + (rng() - 0.5) * curvature * 0.45) * t,
      y: curDir.y - gravity * 0.34 * t + (rng() - 0.48) * curvature * 0.12,
      z: curDir.z + (bendZ * 0.45 + (rng() - 0.5) * curvature * 0.45) * t,
    });
    curPos = {
      x: curPos.x + curDir.x * segLen,
      y: curPos.y + curDir.y * segLen,
      z: curPos.z + curDir.z * segLen,
    };
    points.push(curPos);
  }
  return { points, endDir: curDir };
}

function shapeBranchDirection(
  parentDir: Vec3,
  azimuth: number,
  angleRad: number,
  crownShape: TreeSpeciesParams['crownShape'],
  level: number
): Vec3 {
  const { right, forward } = buildOrthonormalBasis(parentDir);
  let spread = angleRad;
  let upLift = 0.0;
  if (crownShape === 'umbrella') {
    spread = Math.min(1.22, angleRad * (level === 1 ? 1.02 : 1.15));
    upLift = level === 1 ? 0.30 : 0.08;
  } else if (crownShape === 'columnar') {
    spread = angleRad * 0.72;
    upLift = 0.42;
  } else if (crownShape === 'conical') {
    spread = angleRad * (level === 1 ? 0.95 : 0.8);
    upLift = 0.28;
  }
  const radialX = right.x * Math.cos(azimuth) + forward.x * Math.sin(azimuth);
  const radialY = right.y * Math.cos(azimuth) + forward.y * Math.sin(azimuth);
  const radialZ = right.z * Math.cos(azimuth) + forward.z * Math.sin(azimuth);

  const sinA = Math.sin(spread);
  const cosA = Math.cos(spread);
  return normalizeVec3({
    x: parentDir.x * cosA + radialX * sinA,
    y: parentDir.y * cosA + radialY * sinA + upLift,
    z: parentDir.z * cosA + radialZ * sinA,
  });
}

function addRandomLeafCardsAroundTip(
  builder: TreeMeshBuilder,
  tip: BranchTip,
  cardCount: number,
  cardSize: number,
  spreadRadius: number,
  species: TreeSpeciesParams,
  rng: () => number
): void {
  const leafUv = getFoliageAtlasUvRect(species.leafSlot);
  const flowerUv = species.flowerSlot !== undefined ? getFoliageAtlasUvRect(species.flowerSlot) : null;
  const flowerRatio = species.flowerRatio ?? 0;

  for (let i = 0; i < cardCount; i++) {
    const yaw = rng() * Math.PI * 2;
    const pitch = (rng() - 0.5) * 1.35;
    const dist = Math.pow(rng(), 0.72) * spreadRadius;
    const ox = Math.cos(yaw) * Math.cos(pitch) * dist;
    const oy = Math.sin(pitch) * dist * 0.68;
    const oz = Math.sin(yaw) * Math.cos(pitch) * dist;
    const halfW = cardSize * (0.42 + rng() * 0.22);
    const halfH = halfW * (species.leafSlot === 2 ? 1.32 : 1.12);
    const minCenterY = Math.max(0.25, halfH * 0.95);
    const cx = tip.pos.x + ox;
    let cy = Math.max(minCenterY, tip.pos.y + oy);
    const cz = tip.pos.z + oz;

    // Random card orientation biased slightly outward around branch tip
    const cardNormal = normalizeVec3({
      x: Math.cos(yaw + (rng() - 0.5) * 1.2),
      y: 0.25 + (rng() - 0.4) * 1.1,
      z: Math.sin(yaw + (rng() - 0.5) * 1.2),
    });
    const basis = buildOrthonormalBasis(cardNormal);
    const roll = rng() * Math.PI * 2;
    const cr = Math.cos(roll);
    const sr = Math.sin(roll);
    const ux = basis.right.x * cr + basis.forward.x * sr;
    const uy = basis.right.y * cr + basis.forward.y * sr;
    const uz = basis.right.z * cr + basis.forward.z * sr;
    const vx = -basis.right.x * sr + basis.forward.x * cr;
    const vy = -basis.right.y * sr + basis.forward.y * cr;
    const vz = -basis.right.z * sr + basis.forward.z * cr;

    // Keep rotated leaf quad corners above ground level (y >= 0.08) so broad canopies never clip soil
    const vertReach = Math.abs(uy) * halfW + Math.abs(vy) * halfH;
    const minSafeY = species.kind === 'shrub' ? vertReach + 0.05 : vertReach + 0.14;
    if (cy < minSafeY) cy = minSafeY;

    const isFlower = flowerUv !== null && rng() < flowerRatio;
    const uv = isFlower ? flowerUv! : leafUv;
    const isShrubFlower = isFlower && species.kind === 'shrub';
    // Push flowering shrub bracts slightly outward and upward so blooms sit vividly on top of the foliage
    const flowerOutScale = isShrubFlower ? 1.18 : 1.0;
    const flowerLiftY = isShrubFlower ? 0.08 : 0.0;
    const adjCx = tip.pos.x + ox * flowerOutScale;
    let adjCy = Math.max(minSafeY, tip.pos.y + oy * flowerOutScale + flowerLiftY);
    const adjCz = tip.pos.z + oz * flowerOutScale;
    if (adjCy < minSafeY) adjCy = minSafeY;

    const shade = 0.88 + rng() * 0.20;
    const fc = isShrubFlower && species.flowerColor ? species.flowerColor : null;
    const baseR = isFlower ? (fc ? fc[0] : 0.98) * shade : species.leafColor[0] * shade;
    const baseG = isFlower ? (fc ? fc[1] : 0.98) * shade : species.leafColor[1] * shade;
    const baseB = isFlower ? (fc ? fc[2] : 0.96) * shade : species.leafColor[2] * shade;

    const windWeight = Math.min(1.0, 0.68 + 0.10 * tip.level + rng() * 0.14);

    builder.addLeafQuad(
      adjCx,
      adjCy,
      adjCz,
      ux,
      uy,
      uz,
      vx,
      vy,
      vz,
      isShrubFlower ? halfW * 0.96 : halfW,
      isShrubFlower ? halfH * 0.96 : halfH,
      uv,
      baseR,
      baseG,
      baseB,
      windWeight
    );
  }
}

function subsamplePolyline(points: Vec3[], radii: number[], targetSegs: number): { points: Vec3[]; radii: number[] } {
  const n = points.length;
  if (n - 1 <= targetSegs || targetSegs < 1) {
    return { points, radii };
  }
  const outPts: Vec3[] = [points[0]];
  const outRad: number[] = [radii[0]];
  for (let s = 1; s < targetSegs; s++) {
    const idx = Math.min(n - 1, Math.round((s / targetSegs) * (n - 1)));
    outPts.push(points[idx]);
    outRad.push(radii[idx]);
  }
  outPts.push(points[n - 1]);
  outRad.push(radii[n - 1]);
  return { points: outPts, radii: outRad };
}

function uvRectKey(uv: [number, number, number, number]): number {
  return Math.round(uv[0] * 1024) * 2048 + Math.round(uv[1] * 1024);
}

/**
 * Computes the largest safe half-extent `h` along unit axis `ax` from `center`
 * so `center +/- ax * h` stays strictly inside `[boxMin, boxMax]`.
 */
function maxHalfExtentInsideBox(
  cx: number,
  cy: number,
  cz: number,
  ax: number,
  ay: number,
  az: number,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number
): number {
  let limit = Infinity;
  const check = (c: number, a: number, lo: number, hi: number) => {
    const absA = Math.abs(a);
    if (absA < 1e-6) return;
    const dist = Math.min(hi - c, c - lo) / absA;
    if (dist < limit) limit = dist;
  };
  check(cx, ax, minX, maxX);
  check(cy, ay, minY, maxY);
  check(cz, az, minZ, maxZ);
  return Math.max(0.05, limit);
}

function emitClusteredLeafCards(
  lod1Builder: TreeMeshBuilder,
  cards: ReadonlyArray<RecordedLeafCard>,
  lod0Meta: FinalizeMetadata,
  maxCards: number,
  initialCellSize: number
): void {
  if (cards.length === 0 || maxCards <= 0) return;

  const yShift = lod0Meta.yShift;
  const uMinX = lod0Meta.bboxMin[0];
  const uMinY = lod0Meta.bboxMin[1] - yShift;
  const uMinZ = lod0Meta.bboxMin[2];
  const uMaxX = lod0Meta.bboxMax[0];
  const uMaxY = lod0Meta.bboxMax[1] - yShift;
  const uMaxZ = lod0Meta.bboxMax[2];
  const ccx = lod0Meta.crownCenter[0];
  const ccy = lod0Meta.crownCenter[1] - yShift;
  const ccz = lod0Meta.crownCenter[2];

  const targetMax = Math.max(1, Math.min(maxCards, Math.max(1, cards.length - 1)));

  const crownSpan = Math.max(uMaxX - uMinX, uMaxY - uMinY, uMaxZ - uMinZ, 1.0);
  const countGrid = (cell: number): Array<RecordedLeafCard[]> => {
    const map = new Map<string, RecordedLeafCard[]>();
    const inv = 1 / cell;
    for (let i = 0; i < cards.length; i++) {
      const c = cards[i];
      const gx = Math.floor((c.cx - uMinX) * inv);
      const gy = Math.floor((c.cy - uMinY) * inv);
      const gz = Math.floor((c.cz - uMinZ) * inv);
      const key = `${gx},${gy},${gz}`;
      let list = map.get(key);
      if (!list) {
        list = [];
        map.set(key, list);
      }
      list.push(c);
    }
    return Array.from(map.values());
  };

  let lo = Math.max(0.18, initialCellSize * 0.35);
  let hi = Math.max(lo * 1.5, Math.min(crownSpan * 0.65, 3.5));
  let clusters = countGrid(lo);
  if (clusters.length > targetMax) {
    let hiClusters = countGrid(hi);
    while (hiClusters.length > targetMax && hi < crownSpan * 2) {
      hi *= 1.5;
      hiClusters = countGrid(hi);
    }
    clusters = hiClusters;
    for (let iter = 0; iter < 12; iter++) {
      const mid = 0.5 * (lo + hi);
      const midClusters = countGrid(mid);
      if (midClusters.length <= targetMax) {
        clusters = midClusters;
        hi = mid;
      } else {
        lo = mid;
      }
    }
  }

  // Hard cap via nearest-pair merge only if grid growth still exceeded targetMax
  if (clusters.length > targetMax) {
    clusters.sort((a, b) => b.length - a.length);
    const kept = clusters.slice(0, targetMax);
    for (let i = targetMax; i < clusters.length; i++) {
      const extra = clusters[i];
      let ex = 0, ey = 0, ez = 0;
      for (const c of extra) {
        ex += c.cx;
        ey += c.cy;
        ez += c.cz;
      }
      ex /= extra.length;
      ey /= extra.length;
      ez /= extra.length;
      let bestIdx = 0;
      let bestDistSq = Infinity;
      for (let k = 0; k < kept.length; k++) {
        const ref = kept[k][0];
        const dx = ref.cx - ex;
        const dy = ref.cy - ey;
        const dz = ref.cz - ez;
        const dSq = dx * dx + dy * dy + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx = k;
        }
      }
      for (const c of extra) kept[bestIdx].push(c);
    }
    clusters = kept;
  }

  for (let ci = 0; ci < clusters.length; ci++) {
    const group = clusters[ci];
    if (group.length === 1) {
      const c = group[0];
      lod1Builder.addLeafQuad(
        c.cx, c.cy, c.cz,
        c.ux, c.uy, c.uz,
        c.vx, c.vy, c.vz,
        c.halfW, c.halfH,
        c.uvRect,
        c.r, c.g, c.b,
        c.windWeight
      );
      continue;
    }

    // Centroid + majority UV slot (so guayacán flower clusters stay bright yellow/pink)
    let cx = 0, cy = 0, cz = 0, ww = 0;
    const slotCounts = new Map<number, { count: number; rect: [number, number, number, number]; r: number; g: number; b: number }>();
    for (let i = 0; i < group.length; i++) {
      const c = group[i];
      cx += c.cx;
      cy += c.cy;
      cz += c.cz;
      ww += c.windWeight;
      const sk = uvRectKey(c.uvRect);
      let entry = slotCounts.get(sk);
      if (!entry) {
        entry = { count: 0, rect: c.uvRect, r: 0, g: 0, b: 0 };
        slotCounts.set(sk, entry);
      }
      entry.count++;
      entry.r += c.r;
      entry.g += c.g;
      entry.b += c.b;
    }
    cx /= group.length;
    cy /= group.length;
    cz /= group.length;
    ww /= group.length;

    let bestSlot: { count: number; rect: [number, number, number, number]; r: number; g: number; b: number } | null = null;
    for (const entry of slotCounts.values()) {
      if (!bestSlot || entry.count > bestSlot.count) bestSlot = entry;
    }
    const winRect = bestSlot!.rect;
    const avgR = bestSlot!.r / bestSlot!.count;
    const avgG = bestSlot!.g / bestSlot!.count;
    const avgB = bestSlot!.b / bestSlot!.count;

    // Mean normal oriented outward from crown center so opposing cards don't cancel out
    const rx = cx - ccx;
    const ry = cy - ccy;
    const rz = cz - ccz;
    let mnx = 0, mny = 0, mnz = 0;
    for (let i = 0; i < group.length; i++) {
      const c = group[i];
      const sign = c.nx * rx + c.ny * ry + c.nz * rz >= 0 ? 1 : -1;
      mnx += c.nx * sign;
      mny += c.ny * sign;
      mnz += c.nz * sign;
    }
    let mnLen = Math.hypot(mnx, mny, mnz);
    if (mnLen < 1e-4) {
      mnx = rx;
      mny = ry;
      mnz = rz;
      mnLen = Math.hypot(mnx, mny, mnz) || 1;
    }
    const meanNormal: Vec3 = { x: mnx / mnLen, y: mny / mnLen, z: mnz / mnLen };

    // Choose tangent basis aligned with the largest card in the cluster projected onto the plane
    let refCard = group[0];
    let refArea = refCard.halfW * refCard.halfH;
    for (let i = 1; i < group.length; i++) {
      const area = group[i].halfW * group[i].halfH;
      if (area > refArea) {
        refArea = area;
        refCard = group[i];
      }
    }
    const dotU = refCard.ux * meanNormal.x + refCard.uy * meanNormal.y + refCard.uz * meanNormal.z;
    let ux = refCard.ux - meanNormal.x * dotU;
    let uy = refCard.uy - meanNormal.y * dotU;
    let uz = refCard.uz - meanNormal.z * dotU;
    const uLen = Math.hypot(ux, uy, uz);
    let vx: number, vy: number, vz: number;
    if (uLen > 1e-4) {
      ux /= uLen;
      uy /= uLen;
      uz /= uLen;
      vx = meanNormal.y * uz - meanNormal.z * uy;
      vy = meanNormal.z * ux - meanNormal.x * uz;
      vz = meanNormal.x * uy - meanNormal.y * ux;
    } else {
      const basis = buildOrthonormalBasis(meanNormal);
      ux = basis.right.x;
      uy = basis.right.y;
      uz = basis.right.z;
      vx = basis.forward.x;
      vy = basis.forward.y;
      vz = basis.forward.z;
    }

    // Size & center cluster card to cover member cards' exact [min, max] extent inside LOD0 bbox
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (let i = 0; i < group.length; i++) {
      const c = group[i];
      const dx = c.cx - cx;
      const dy = c.cy - cy;
      const dz = c.cz - cz;
      const projU = dx * ux + dy * uy + dz * uz;
      const projV = dx * vx + dy * vy + dz * vz;
      const radU =
        Math.abs(c.ux * ux + c.uy * uy + c.uz * uz) * c.halfW +
        Math.abs(c.vx * ux + c.vy * uy + c.vz * uz) * c.halfH;
      const radV =
        Math.abs(c.ux * vx + c.uy * vy + c.uz * vz) * c.halfW +
        Math.abs(c.vx * vx + c.vy * vy + c.vz * vz) * c.halfH;
      if (projU - radU < minU) minU = projU - radU;
      if (projU + radU > maxU) maxU = projU + radU;
      if (projV - radV < minV) minV = projV - radV;
      if (projV + radV > maxV) maxV = projV + radV;
    }

    const midU = 0.5 * (minU + maxU);
    const midV = 0.5 * (minV + maxV);
    const cardX = Math.max(uMinX, Math.min(uMaxX, cx + ux * midU + vx * midV));
    const cardY = Math.max(uMinY, Math.min(uMaxY, cy + uy * midU + vy * midV));
    const cardZ = Math.max(uMinZ, Math.min(uMaxZ, cz + uz * midU + vz * midV));
    const maxHalfU = maxHalfExtentInsideBox(cardX, cardY, cardZ, ux, uy, uz, uMinX, uMinY, uMinZ, uMaxX, uMaxY, uMaxZ);
    const maxHalfV = maxHalfExtentInsideBox(cardX, cardY, cardZ, vx, vy, vz, uMinX, uMinY, uMinZ, uMaxX, uMaxY, uMaxZ);
    // Slight inflation compensates for rounded foliage alpha corners when merging 2+ cards
    const halfW = Math.min(0.5 * (maxU - minU) * 1.12, maxHalfU);
    const halfH = Math.min(0.5 * (maxV - minV) * 1.12, maxHalfV);

    lod1Builder.addLeafQuad(
      cardX, cardY, cardZ,
      ux, uy, uz,
      vx, vy, vz,
      halfW, halfH,
      winRect,
      avgR, avgG, avgB,
      ww
    );
  }
}

function emitDerivedSkeleton(
  lod1Builder: TreeMeshBuilder,
  tubes: ReadonlyArray<RecordedTube>,
  lod1MaxTris: number,
  maxLeafReserveTris: number,
  trunkSides: number,
  branchSides: number,
  branchTargetSegs?: number
): void {
  const estimateTubeTris = (ptsLen: number, sides: number, capEnd: boolean): number => {
    const segs = Math.max(1, ptsLen - 1);
    return segs * sides * 2 + (capEnd ? sides : 0);
  };

  let estTotal = 0;
  for (let i = 0; i < tubes.length; i++) {
    const t = tubes[i];
    const sides = t.level === 0 ? trunkSides : branchSides;
    const ptsLen = branchTargetSegs && t.level > 0 ? Math.min(t.points.length, branchTargetSegs + 1) : t.points.length;
    estTotal += estimateTubeTris(ptsLen, sides, t.capEnd);
  }

  const maxWoodTris = Math.max(40, lod1MaxTris - maxLeafReserveTris);
  let adaptiveBranchSegs = branchTargetSegs ?? 3;
  let adaptiveBranchSides = branchSides;
  if (estTotal > maxWoodTris && adaptiveBranchSegs > 2) {
    adaptiveBranchSegs = 2;
    estTotal = 0;
    for (let i = 0; i < tubes.length; i++) {
      const t = tubes[i];
      const sides = t.level === 0 ? trunkSides : adaptiveBranchSides;
      const ptsLen = t.level > 0 ? Math.min(t.points.length, adaptiveBranchSegs + 1) : t.points.length;
      estTotal += estimateTubeTris(ptsLen, sides, t.capEnd);
    }
  }
  if (estTotal > maxWoodTris && adaptiveBranchSegs > 1) {
    adaptiveBranchSegs = 1;
    estTotal = 0;
    for (let i = 0; i < tubes.length; i++) {
      const t = tubes[i];
      const sides = t.level === 0 ? trunkSides : adaptiveBranchSides;
      const ptsLen = t.level > 0 ? Math.min(t.points.length, adaptiveBranchSegs + 1) : t.points.length;
      estTotal += estimateTubeTris(ptsLen, sides, t.capEnd);
    }
  }
  if (estTotal > maxWoodTris && adaptiveBranchSides > 3) {
    adaptiveBranchSides = 3;
  }

  for (let i = 0; i < tubes.length; i++) {
    const t = tubes[i];
    const sides = t.level === 0 ? trunkSides : adaptiveBranchSides;
    const sub =
      t.level > 0 && t.points.length - 1 > adaptiveBranchSegs
        ? subsamplePolyline(t.points, t.radii, adaptiveBranchSegs)
        : t.level === 0 && t.points.length - 1 > 5
          ? subsamplePolyline(t.points, t.radii, 5)
          : { points: t.points, radii: t.radii };
    // Preserve bark texture & root fluting on LOD1 trunk while keeping triangle count low
    const lod1BarkOpts: TubeBarkOptions | undefined = t.barkOpts
      ? {
          ...t.barkOpts,
          uvSeam: t.level === 0 && t.barkOpts.uvMode !== 'smooth',
          barkRidgeAmp: 0,
        }
      : undefined;
    lod1Builder.addTube(
      sub.points,
      sub.radii,
      sides,
      t.baseColor,
      t.aoStart,
      t.aoEnd,
      t.windStart,
      t.windEnd,
      t.capEnd,
      undefined,
      -1,
      lod1BarkOpts
    );
  }
}

function getBroadleafBarkStyle(id: TreeSpeciesId): BarkStyleId {
  if (id === 'saman') return 'saman';
  if (id === 'mango') return 'mango';
  if (id === 'urapan') return 'urapan';
  if (id === 'arbusto' || id === 'veranera' || id === 'duranta') return 'shrub';
  return 'guayacan';
}

interface TrunkProfile {
  sides: number;
  segs: number;
  flareGain: number;
  flareSharpness: number;
  boleShrink: number;
  fluteLobes: number;
  fluteAmp: number;
  fluteFade: number;
  fluteTwist: number;
  ridgeAmp: number;
  ridgeFreq: number;
  leanRange: number;
  curveScale: number;
  buttressCount: number;
  buttressReachMin: number;
  buttressReachMax: number;
  buttressHeightFrac: number;
  hasStaggeredFork: boolean;
}

function getBroadleafTrunkProfile(species: TreeSpeciesParams): TrunkProfile {
  switch (species.id) {
    case 'saman':
      return {
        sides: 9,
        segs: 6,
        flareGain: 0.56,
        flareSharpness: 4.6,
        boleShrink: 0.22,
        fluteLobes: 5,
        fluteAmp: 0.20,
        fluteFade: 0.48,
        fluteTwist: 0,
        ridgeAmp: 0,
        ridgeFreq: 7,
        leanRange: 0.14,
        curveScale: 0.55,
        buttressCount: 4,
        buttressReachMin: 1.75,
        buttressReachMax: 2.10,
        buttressHeightFrac: 0.28,
        hasStaggeredFork: true,
      };
    case 'mango':
      return {
        sides: 8,
        segs: 6,
        flareGain: 0.42,
        flareSharpness: 5.0,
        boleShrink: 0.20,
        fluteLobes: 4,
        fluteAmp: 0.15,
        fluteFade: 0.44,
        fluteTwist: 0,
        ridgeAmp: 0,
        ridgeFreq: 8,
        leanRange: 0.16,
        curveScale: 0.58,
        buttressCount: 3,
        buttressReachMin: 1.48,
        buttressReachMax: 1.72,
        buttressHeightFrac: 0.20,
        hasStaggeredFork: true,
      };
    case 'urapan':
      return {
        sides: 8,
        segs: 6,
        flareGain: 0.30,
        flareSharpness: 5.4,
        boleShrink: 0.27,
        fluteLobes: 3,
        fluteAmp: 0.10,
        fluteFade: 0.38,
        fluteTwist: 0,
        ridgeAmp: 0,
        ridgeFreq: 6,
        leanRange: 0.10,
        curveScale: 0.44,
        buttressCount: 3,
        buttressReachMin: 1.32,
        buttressReachMax: 1.48,
        buttressHeightFrac: 0.16,
        hasStaggeredFork: true,
      };
    case 'arbusto':
    case 'veranera':
      return {
        sides: 5,
        segs: 3,
        flareGain: 0.24,
        flareSharpness: 5.0,
        boleShrink: 0.28,
        fluteLobes: 0,
        fluteAmp: 0,
        fluteFade: 0.35,
        fluteTwist: 0,
        ridgeAmp: 0,
        ridgeFreq: 5,
        leanRange: species.id === 'veranera' ? 0.30 : 0.22,
        curveScale: species.id === 'veranera' ? 0.72 : 0.62,
        buttressCount: 0,
        buttressReachMin: 1.0,
        buttressReachMax: 1.0,
        buttressHeightFrac: 0.0,
        hasStaggeredFork: false,
      };
    default:
      // guayacan_amarillo & guayacan_rosado
      return {
        sides: 8,
        segs: 5,
        flareGain: 0.36,
        flareSharpness: 5.1,
        boleShrink: 0.22,
        fluteLobes: 4,
        fluteAmp: 0.13,
        fluteFade: 0.42,
        fluteTwist: 0,
        ridgeAmp: 0,
        ridgeFreq: 7,
        leanRange: 0.14,
        curveScale: 0.56,
        buttressCount: 3,
        buttressReachMin: 1.38,
        buttressReachMax: 1.58,
        buttressHeightFrac: 0.18,
        hasStaggeredFork: true,
      };
  }
}

function generateRecursiveTreePair(
  species: TreeSpeciesParams,
  seed: number
): { lod0: RawTreeGeometryData; lod1: RawTreeGeometryData } {
  const rng = createSeededRng(seed);
  const builder = new TreeMeshBuilder(true);
  const isShrub = species.kind === 'shrub';
  const barkStyle = getBroadleafBarkStyle(species.id);
  const profile = getBroadleafTrunkProfile(species);

  const variantHeightScale = 0.90 + rng() * 0.22;
  const trunkH = species.trunkHeightM * variantHeightScale;
  const trunkR = species.trunkRadiusM * (0.92 + rng() * 0.18);
  const maxLevels = species.levels;
  const barkSeed = rng() * Math.PI * 2;
  const flutePhase = rng() * Math.PI * 2;

  const trunkBarkOpts: TubeBarkOptions = {
    uvMode: 'broadleaf',
    uvSeam: true,
    fluteLobes: profile.fluteLobes,
    fluteAmp: profile.fluteAmp,
    fluteFade: profile.fluteFade,
    fluteTwist: profile.fluteTwist * (rng() < 0.5 ? 1 : -1),
    flutePhase,
    barkRidgeAmp: profile.ridgeAmp,
    barkRidgeFreq: profile.ridgeFreq,
    barkSeed,
    barkStyle,
    rootContactAo: true,
  };

  const branchBarkOpts: TubeBarkOptions = {
    uvMode: 'broadleaf',
    uvSeam: false,
    barkRidgeAmp: 0,
    barkSeed: barkSeed + 1.1,
    barkStyle,
    collarDarken: true,
  };

  const tips: BranchTip[] = [];

  const growBranch = (
    origin: Vec3,
    parentDir: Vec3,
    parentLen: number,
    parentRad: number,
    level: number,
    windParent: number,
    customCount?: number,
    customAzOffset?: number
  ): void => {
    const baseCount =
      customCount !== undefined
        ? customCount
        : level === 1 && !isShrub
          ? species.branchesPerLevel + (rng() < 0.45 ? 1 : 0)
          : Math.max(2, species.branchesPerLevel - (level >= 3 ? 1 : 0));

    // For columnar/urapán add a slight central leader on the upper main fork
    const addLeader = customCount === undefined && level === 1 && species.crownShape === 'columnar';
    const totalCount = addLeader ? baseCount + 1 : baseCount;
    const azBase = customAzOffset ?? rng() * Math.PI * 2;

    for (let i = 0; i < totalCount; i++) {
      const isLeader = addLeader && i === totalCount - 1;
      const az = azBase + (i / Math.max(1, baseCount)) * Math.PI * 2 + (rng() - 0.5) * 0.68;
      const branchDir = isLeader
        ? normalizeVec3({
            x: parentDir.x * 0.65 + (rng() - 0.5) * 0.22,
            y: 1.0,
            z: parentDir.z * 0.65 + (rng() - 0.5) * 0.22,
          })
        : shapeBranchDirection(
            parentDir,
            az,
            species.branchAngleRad * (0.84 + rng() * 0.34),
            species.crownShape,
            level
          );

      // Embed primary branch origins deeper inside the trunk so Y-forks blend seamlessly
      const embed = parentRad * (level === 1 ? 0.46 : 0.30);
      const startPt: Vec3 = {
        x: origin.x - branchDir.x * embed,
        y: origin.y - branchDir.y * embed,
        z: origin.z - branchDir.z * embed,
      };
      const len = parentLen * species.lengthDecay * (0.84 + rng() * 0.32) * (isLeader ? 1.24 : 1.0);
      const radStart = Math.max(0.018, parentRad * species.radiusDecay * (0.90 + rng() * 0.16));
      const radEnd = Math.max(0.012, radStart * 0.58);
      const sides = level === 1 && !isShrub ? 6 : level <= 2 ? 5 : 3;
      const segs = level === 1 ? 3 : level === 2 ? 2 : 1;

      const path = makeCurvedBranchPoints(
        startPt,
        branchDir,
        len,
        segs,
        species.curvature * (0.78 + 0.22 * level),
        species.gravity * (0.50 + 0.25 * level),
        rng
      );
      // Flared branch collar at s=0 so primary limbs emerge organically instead of stuck-on pipes
      const radii: number[] = [];
      const collarGain = level === 1 && !isShrub ? 1.32 : level === 2 ? 1.14 : 1.0;
      for (let s = 0; s <= segs; s++) {
        const st = s / segs;
        const baseR = radStart + (radEnd - radStart) * st;
        const collar = s === 0 ? collarGain : s === 1 ? 1 + (collarGain - 1) * 0.22 : 1.0;
        const rHere = baseR * collar;
        radii.push(rHere);
        // Never allow drooping twigs to dip below the trunk base and lift the tree off y = 0
        const minBranchY = 0.16 + rHere;
        if (path.points[s].y < minBranchY) {
          path.points[s] = { x: path.points[s].x, y: minBranchY, z: path.points[s].z };
        }
      }
      const windEnd = Math.min(0.62, windParent + 0.13);
      const aoStart = Math.min(0.95, 0.72 + level * 0.06);
      const aoEnd = Math.min(1.0, aoStart + 0.12);
      builder.addTube(
        path.points,
        radii,
        sides,
        species.barkColor,
        aoStart,
        aoEnd,
        windParent,
        windEnd,
        true,
        undefined,
        level === 1 ? 1 : -1,
        level <= 2 ? { ...branchBarkOpts, uvSeam: level === 1 && !isShrub } : undefined
      );

      const endPt = path.points[path.points.length - 1];
      if (level >= maxLevels) {
        tips.push({ pos: endPt, dir: path.endDir, level, radius: radEnd });
        if ((species.crownShape === 'umbrella' || species.id === 'mango') && path.points.length >= 2) {
          tips.push({ pos: path.points[Math.floor(path.points.length * 0.5)], dir: path.endDir, level, radius: radStart });
        }
      } else {
        if (level === 1 && species.crownShape === 'columnar' && path.points.length >= 3) {
          tips.push({ pos: path.points[1], dir: path.endDir, level: 2, radius: radStart });
        }
        growBranch(endPt, path.endDir, len, radEnd, level + 1, windEnd);
      }
    }
  };

  if (isShrub) {
    // Multi-stemmed woody shrub clump radiating symmetrically around (0, 0) (no mini-palm pole!)
    const isVeranera = species.id === 'veranera';
    const stemCount = isVeranera ? 5 : 4;
    const baseBranchLen = (isVeranera ? 1.02 : 0.94) * variantHeightScale;
    const azStart = rng() * Math.PI * 2;
    const baseOff = 0.045;
    const stemRBase = trunkR * 0.72;
    for (let st = 0; st < stemCount; st++) {
      const az = azStart + (st / stemCount) * Math.PI * 2;
      const stemOrigin: Vec3 = { x: Math.cos(az) * baseOff, y: 0, z: Math.sin(az) * baseOff };
      const spreadMin = isVeranera ? 0.42 : 0.34;
      const stemDir = normalizeVec3({
        x: Math.cos(az) * (spreadMin + rng() * 0.14),
        y: 1.0,
        z: Math.sin(az) * (spreadMin + rng() * 0.14),
      });
      const stemH = trunkH * (1.05 + rng() * 0.40);
      const stemR = stemRBase * (st % 2 === 0 ? 1.04 : 0.96);
      const stemPath = makeCurvedBranchPoints(
        stemOrigin,
        stemDir,
        stemH,
        profile.segs,
        species.curvature * (isVeranera ? 0.80 : 0.72),
        isVeranera ? 0.08 : 0.04,
        rng
      );
      const stemRadii: number[] = [];
      for (let i = 0; i <= profile.segs; i++) {
        const t = i / profile.segs;
        const flare = 1 + profile.flareGain * Math.exp(-t * profile.flareSharpness);
        stemRadii.push(stemR * flare * (1 - profile.boleShrink * t));
      }
      builder.addTube(
        stemPath.points,
        stemRadii,
        profile.sides,
        species.barkColor,
        0.54,
        0.84,
        0.0,
        0.12,
        true,
        undefined,
        0,
        { ...trunkBarkOpts, uvSeam: false, barkSeed: barkSeed + st * 1.7 }
      );
      const stemTop = stemPath.points[stemPath.points.length - 1];
      growBranch(stemTop, stemPath.endDir, baseBranchLen * 0.92, stemRadii[stemRadii.length - 1], 1, 0.12, 2, az - 0.7);
    }
    tips.push({ pos: { x: 0, y: trunkH * 1.4, z: 0 }, dir: { x: 0, y: 1, z: 0 }, level: 2, radius: 0.05 });
    if (isVeranera) {
      // Upper crown tip fills the blooming dome silhouette when viewed from above
      tips.push({ pos: { x: 0, y: trunkH * 2.0, z: 0 }, dir: { x: 0, y: 1, z: 0 }, level: 2, radius: 0.05 });
    }
  } else {
    // Broadleaf trunk with smooth exponential root flare, subtle natural crook, and fluted buttresses
    const leanX = (rng() - 0.5) * profile.leanRange;
    const leanZ = (rng() - 0.5) * profile.leanRange;
    const startDir = normalizeVec3({ x: leanX, y: 1.0, z: leanZ });
    const trunkPath = makeCurvedBranchPoints(
      { x: 0, y: 0, z: 0 },
      startDir,
      trunkH,
      profile.segs,
      species.curvature * profile.curveScale,
      0.02,
      rng
    );
    const trunkRadii: number[] = [];
    for (let i = 0; i <= profile.segs; i++) {
      const t = i / profile.segs;
      const flare = 1 + profile.flareGain * Math.exp(-t * profile.flareSharpness);
      // Slight organic mid-bole swell (entasis) + graceful taper toward upper fork
      const entasis = 1 + 0.05 * Math.sin(t * Math.PI);
      const taper = 1 - profile.boleShrink * Math.pow(t, 1.15);
      trunkRadii.push(trunkR * flare * entasis * taper);
    }
    builder.addTube(
      trunkPath.points,
      trunkRadii,
      profile.sides,
      species.barkColor,
      0.58,
      0.88,
      0.0,
      0.14,
      true,
      undefined,
      0,
      trunkBarkOpts
    );

    // Grounded arching surface buttress root spurs (LOD0 close-up detail, balanced around origin!)
    if (profile.buttressCount > 0) {
      const rootAzBase = flutePhase + 0.15;
      for (let r = 0; r < profile.buttressCount; r++) {
        const raz = rootAzBase + (r / profile.buttressCount) * Math.PI * 2 + (rng() - 0.5) * 0.24;
        const dx = Math.cos(raz);
        const dz = Math.sin(raz);
        const reach =
          trunkR *
          (profile.buttressReachMin + rng() * (profile.buttressReachMax - profile.buttressReachMin));
        const rootTopH = trunkH * profile.buttressHeightFrac * (0.85 + rng() * 0.30);
        // Ground-level anchor -> mid-arch -> embedded cleanly inside lower trunk
        const p0: Vec3 = { x: dx * reach, y: 0.0, z: dz * reach };
        const p1: Vec3 = { x: dx * (reach * 0.56), y: rootTopH * 0.32, z: dz * (reach * 0.56) };
        const p2: Vec3 = { x: dx * (trunkR * 0.38), y: rootTopH, z: dz * (trunkR * 0.38) };
        const rBase = trunkR * (species.id === 'saman' ? 0.34 : 0.26);
        const rootColor: [number, number, number] = [
          species.barkColor[0] * 0.94,
          species.barkColor[1] * 0.93,
          species.barkColor[2] * 0.91,
        ];
        builder.addTube(
          [p0, p1, p2],
          [rBase * 0.56, rBase * 0.92, rBase * 0.72],
          5,
          rootColor,
          0.48,
          0.74,
          0.0,
          0.0,
          true,
          undefined,
          -1,
          { uvMode: 'broadleaf', uvSeam: false, barkSeed: barkSeed + r * 2.3, barkStyle, rootContactAo: true }
        );
      }
    }

    const baseBranchLen =
      trunkH * (species.crownShape === 'umbrella' ? 0.96 : species.crownShape === 'columnar' ? 0.78 : 0.85);
    const trunkTop = trunkPath.points[trunkPath.points.length - 1];
    const trunkTopRad = trunkRadii[trunkRadii.length - 1];

    if (profile.hasStaggeredFork && trunkPath.points.length >= 5) {
      // Stagger lower primary scaffold limbs off the upper ~30% of the trunk so crowns form true Y-forks
      // instead of a palm-top radial starburst emerging from a single point!
      const forkAz0 = rng() * Math.PI * 2;
      const lowerIdx = Math.max(3, Math.floor(trunkPath.points.length * (species.id === 'saman' ? 0.78 : 0.74)));
      const lowerPt = trunkPath.points[lowerIdx];
      const lowerRad = trunkRadii[lowerIdx];
      growBranch(
        lowerPt,
        trunkPath.endDir,
        baseBranchLen * (species.crownShape === 'columnar' ? 0.78 : 0.92),
        lowerRad * (species.crownShape === 'columnar' ? 0.78 : 0.86),
        1,
        0.10,
        species.id === 'saman' ? 2 : 1,
        forkAz0
      );

      // Upper main crown fork carries the remaining scaffold boughs rotated away from lower limb
      const upperCount =
        species.id === 'saman'
          ? Math.max(2, species.branchesPerLevel - 1)
          : Math.max(2, species.branchesPerLevel);
      growBranch(
        trunkTop,
        trunkPath.endDir,
        baseBranchLen,
        trunkTopRad,
        1,
        0.14,
        upperCount,
        forkAz0 + Math.PI / Math.max(2, upperCount)
      );

      // Optional mid-upper lateral limb on columnar urapán / broad trees for layered branching
      if (species.crownShape === 'columnar') {
        const midIdx = Math.max(2, Math.floor(trunkPath.points.length * 0.84));
        growBranch(
          trunkPath.points[midIdx],
          trunkPath.endDir,
          baseBranchLen * 0.74,
          trunkRadii[midIdx] * 0.76,
          1,
          0.12,
          2,
          forkAz0 + 1.9
        );
      }
    } else {
      growBranch(trunkTop, trunkPath.endDir, baseBranchLen, trunkTopRad, 1, 0.14);
    }
  }

  // Distribute leaf cards across branch tips while strictly honoring triangle budgets
  const tipCount = Math.max(1, tips.length);
  const woodTris = builder.triCount;
  const maxAllowedLeafTris = Math.max(0, species.lod0MaxTris - woodTris);
  const maxLeafCards = Math.max(0, Math.floor(maxAllowedLeafTris / 2));
  const targetCards = Math.min(maxLeafCards, species.leafDensity);

  const cardsPerTipBase = Math.floor(targetCards / tipCount);
  let remainder = targetCards - cardsPerTipBase * tipCount;
  const cardSize = species.leafCardSizeM;
  const spreadRadius = isShrub ? 0.45 : species.crownShape === 'umbrella' ? 1.55 : 1.18;

  for (let i = 0; i < tipCount; i++) {
    const nCards = cardsPerTipBase + (remainder > 0 ? 1 : 0);
    if (remainder > 0) remainder--;
    if (nCards <= 0) continue;
    addRandomLeafCardsAroundTip(builder, tips[i], nCards, cardSize, spreadRadius, species, rng);
  }

  const lod0 = builder.finalize();
  const lod0Meta = builder.lastFinalizeMeta!;

  // Derive LOD1 directly from LOD0's trunk + level-1 branches + spatially clustered leaf cards
  const lod1Builder = new TreeMeshBuilder(false);
  emitDerivedSkeleton(lod1Builder, builder.recordedTubes, species.lod1MaxTris, 200, 5, 4, 3);
  const remainingLeafCards = Math.max(1, Math.floor((species.lod1MaxTris - lod1Builder.triCount) / 2));
  const crownSpan = Math.max(
    lod0.bboxMax[0] - lod0.bboxMin[0],
    lod0.bboxMax[1] - lod0.bboxMin[1],
    lod0.bboxMax[2] - lod0.bboxMin[2]
  );
  const baseCell = isShrub ? Math.max(0.28, Math.min(0.6, crownSpan * 0.14)) : 1.0;
  emitClusteredLeafCards(lod1Builder, builder.recordedCards, lod0Meta, remainingLeafCards, baseCell);
  const lod1 = lod1Builder.finalize(lod0Meta);

  return { lod0, lod1 };
}

function generatePalmTreePair(
  species: TreeSpeciesParams,
  seed: number
): { lod0: RawTreeGeometryData; lod1: RawTreeGeometryData } {
  const rng = createSeededRng(seed);
  const builder = new TreeMeshBuilder(true);

  const height = species.trunkHeightM * (0.90 + rng() * 0.24);
  const baseRadius = species.trunkRadiusM * (0.90 + rng() * 0.20);
  const segs = 14;
  const sides = 7;

  // Graceful curved trunk
  const bendDirAng = rng() * Math.PI * 2;
  const bendMag = 0.85 + rng() * 1.45;
  const points: Vec3[] = [];
  const radii: number[] = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const curve = Math.sin(t * Math.PI * 0.85) * bendMag * t;
    points.push({
      x: Math.cos(bendDirAng) * curve,
      y: height * t,
      z: Math.sin(bendDirAng) * curve,
    });
    const taper = 1.0 - 0.34 * t;
    const flare = i === 0 ? 1.28 : 1.0;
    radii.push(baseRadius * flare * taper);
  }

  // Ringed palm bark modulation on LOD0 + horizontal annular leaf-scar texture
  const ringMod = (segIdx: number) => (segIdx > 0 && segIdx < segs ? (segIdx % 2 === 0 ? 1.09 : 0.96) : 1.0);
  builder.addTube(
    points,
    radii,
    sides,
    species.barkColor,
    0.58,
    0.86,
    0.0,
    0.38,
    true,
    ringMod,
    0,
    { uvMode: 'palm', uvSeam: true, barkStyle: 'palm', rootContactAo: true }
  );

  const crownBase = points[points.length - 1];
  const crownShaftTop: Vec3 = { x: crownBase.x, y: crownBase.y + 0.55, z: crownBase.z };
  builder.addTube(
    [crownBase, crownShaftTop],
    [baseRadius * 0.72, baseRadius * 0.45],
    6,
    [0.24, 0.42, 0.18],
    0.72,
    0.92,
    0.38,
    0.46,
    true,
    undefined,
    1
  );

  // Arching segmented palm fronds using slot 3
  const frondUv = getFoliageAtlasUvRect(species.leafSlot);
  const [u0, v0, u1, v1] = frondUv;
  const frondCount = 14;
  const frondSegs = 4;
  const frondLen = species.leafCardSizeM * (0.94 + rng() * 0.22);
  const frondWidth = 1.38;

  const emitFrond = (target: TreeMeshBuilder, frond: RecordedFrondArc, segCount: number): void => {
    const [fu0, fv0, fu1, fv1] = frond.uvRect;
    let prevL = -1;
    let prevR = -1;
    for (let s = 0; s <= segCount; s++) {
      const t = s / segCount;
      const dist = t * frond.fLen;
      const archY = frond.originY + frond.lift * t - frond.droop * t * t;
      const widthEnv = (0.34 + 0.66 * Math.sin(Math.pow(t, 0.7) * Math.PI * 0.96)) * frond.frondWidth * 0.5;
      const vDrop = widthEnv * 0.22; // Gentle V-fold along leaflets
      const cx = frond.originX + frond.dirX * dist;
      const cz = frond.originZ + frond.dirZ * dist;
      const ww = 0.44 + t * 0.52;
      const vUv = fv0 + (fv1 - fv0) * t;
      const nx = frond.dirX * 0.2;
      const ny = 0.95;
      const nz = frond.dirZ * 0.2;

      const li = target.addVertex(
        cx - frond.sideX * widthEnv,
        archY - vDrop,
        cz - frond.sideZ * widthEnv,
        nx, ny, nz,
        fu0, vUv,
        frond.cr, frond.cg, frond.cb,
        ww, 1.0
      );
      const ri = target.addVertex(
        cx + frond.sideX * widthEnv,
        archY - vDrop,
        cz + frond.sideZ * widthEnv,
        nx, ny, nz,
        fu1, vUv,
        frond.cr, frond.cg, frond.cb,
        ww, 1.0
      );
      if (s > 0) {
        target.addTri(prevL, prevR, li);
        target.addTri(prevR, ri, li);
      }
      prevL = li;
      prevR = ri;
    }
  };

  for (let f = 0; f < frondCount; f++) {
    const tier = f < Math.ceil(frondCount * 0.38) ? 0 : f < Math.ceil(frondCount * 0.75) ? 1 : 2;
    const az = (f / frondCount) * Math.PI * 2 + (rng() - 0.5) * 0.34;
    const dirX = Math.cos(az);
    const dirZ = Math.sin(az);
    const sideX = -dirZ;
    const sideZ = dirX;
    const lift = tier === 0 ? 2.15 : tier === 1 ? 1.05 : 0.12;
    const droop = tier === 0 ? 2.2 : tier === 1 ? 2.85 : 3.45;
    const fLen = frondLen * (tier === 0 ? 0.84 : tier === 1 ? 1.02 : 0.96);
    const shade = (tier === 0 ? 1.04 : tier === 1 ? 0.94 : 0.82) * (0.92 + rng() * 0.14);
    const arc: RecordedFrondArc = {
      dirX,
      dirZ,
      sideX,
      sideZ,
      originX: crownShaftTop.x,
      originY: crownShaftTop.y,
      originZ: crownShaftTop.z,
      lift,
      droop,
      fLen,
      frondWidth,
      cr: species.leafColor[0] * shade,
      cg: species.leafColor[1] * shade,
      cb: species.leafColor[2] * shade,
      uvRect: [u0, v0, u1, v1],
    };
    builder.recordedFronds.push(arc);
    emitFrond(builder, arc, frondSegs);
  }

  const lod0 = builder.finalize();
  const lod0Meta = builder.lastFinalizeMeta!;

  // Derive LOD1 directly from LOD0's exact trunk + crown shaft + all 14 frond arcs (fewer segments)
  const lod1Builder = new TreeMeshBuilder(false);
  const trunkTube = builder.recordedTubes[0];
  const trunkSub = subsamplePolyline(trunkTube.points, trunkTube.radii, 7);
  lod1Builder.addTube(
    trunkSub.points,
    trunkSub.radii,
    5,
    trunkTube.baseColor,
    trunkTube.aoStart,
    trunkTube.aoEnd,
    trunkTube.windStart,
    trunkTube.windEnd,
    trunkTube.capEnd,
    undefined,
    -1,
    { uvMode: 'palm', uvSeam: true, barkStyle: 'palm' }
  );
  const shaftTube = builder.recordedTubes[1];
  lod1Builder.addTube(
    shaftTube.points,
    shaftTube.radii,
    5,
    shaftTube.baseColor,
    shaftTube.aoStart,
    shaftTube.aoEnd,
    shaftTube.windStart,
    shaftTube.windEnd,
    shaftTube.capEnd
  );
  for (let f = 0; f < builder.recordedFronds.length; f++) {
    emitFrond(lod1Builder, builder.recordedFronds[f], 4);
  }
  const lod1 = lod1Builder.finalize(lod0Meta);

  return { lod0, lod1 };
}

function generateGuaduaClumpPair(
  species: TreeSpeciesParams,
  seed: number
): { lod0: RawTreeGeometryData; lod1: RawTreeGeometryData } {
  const rng = createSeededRng(seed);
  const builder = new TreeMeshBuilder(true);

  const culmCount = 8;
  const culmSegs = 6;
  const culmSides = 5;
  const leafTips: BranchTip[] = [];

  for (let c = 0; c < culmCount; c++) {
    const az = (c / culmCount) * Math.PI * 2 + (rng() - 0.5) * 0.55;
    const baseDist = c === 0 ? 0.0 : 0.22 + rng() * 0.42;
    const h = species.trunkHeightM * (0.76 + rng() * 0.44);
    const rad = species.trunkRadiusM * (0.82 + rng() * 0.28);
    const splay = 0.08 + rng() * 0.14;
    const bend = (0.38 + rng() * 0.52) * h * 0.18;

    const points: Vec3[] = [];
    const radii: number[] = [];
    const ox = Math.cos(az) * baseDist;
    const oz = Math.sin(az) * baseDist;
    for (let i = 0; i <= culmSegs; i++) {
      const t = i / culmSegs;
      const arch = Math.pow(t, 1.85) * bend + t * splay * h * 0.35;
      points.push({
        x: ox + Math.cos(az) * arch,
        y: h * t * (1 - 0.08 * t * t),
        z: oz + Math.sin(az) * arch,
      });
      radii.push(rad * (1 - 0.46 * t));
    }

    const nodeRingMod = (segIdx: number) => (segIdx > 0 && segIdx < culmSegs ? 1.04 : 1.0);
    const tint = 0.88 + rng() * 0.22;
    const culmColor: [number, number, number] = [
      species.barkColor[0] * tint,
      species.barkColor[1] * tint,
      species.barkColor[2] * tint,
    ];
    builder.addTube(
      points,
      radii,
      culmSides,
      culmColor,
      0.58,
      0.94,
      0.0,
      0.54,
      true,
      nodeRingMod,
      1,
      { uvMode: 'smooth', barkStyle: 'guadua' }
    );

    // Fine arching leaf plumes on upper 45% of each culm
    const startSeg = Math.max(1, Math.floor(culmSegs * 0.52));
    for (let s = startSeg; s <= culmSegs; s++) {
      const pt = points[s];
      leafTips.push({
        pos: pt,
        dir: { x: Math.cos(az) * 0.7, y: 0.45, z: Math.sin(az) * 0.7 },
        level: 2,
        radius: radii[s],
      });
    }
  }

  const woodTris = builder.triCount;
  const maxCards = Math.max(36, Math.floor((species.lod0MaxTris - woodTris) / 2));
  const targetCards = Math.min(maxCards, species.leafDensity);
  const perTip = Math.max(1, Math.floor(targetCards / Math.max(1, leafTips.length)));
  let rem = Math.max(0, targetCards - perTip * leafTips.length);
  const cardSize = species.leafCardSizeM;

  for (const tip of leafTips) {
    const n = perTip + (rem > 0 ? 1 : 0);
    if (rem > 0) rem--;
    addRandomLeafCardsAroundTip(builder, tip, n, cardSize, 0.85, species, rng);
  }

  const lod0 = builder.finalize();
  const lod0Meta = builder.lastFinalizeMeta!;

  // Derive LOD1 directly from ALL 8 LOD0 culms (3 segments, 4 sides) + clustered leaf cards
  const lod1Builder = new TreeMeshBuilder(false);
  emitDerivedSkeleton(lod1Builder, builder.recordedTubes, species.lod1MaxTris, 140, 4, 4, 3);
  const remainingLeafCards = Math.max(1, Math.floor((species.lod1MaxTris - lod1Builder.triCount) / 2));
  emitClusteredLeafCards(lod1Builder, builder.recordedCards, lod0Meta, remainingLeafCards, 0.9);
  const lod1 = lod1Builder.finalize(lod0Meta);

  return { lod0, lod1 };
}

function generateFanPalmTreePair(
  species: TreeSpeciesParams,
  seed: number
): { lod0: RawTreeGeometryData; lod1: RawTreeGeometryData } {
  const rng = createSeededRng(seed);
  const builder = new TreeMeshBuilder(true);

  const height = species.trunkHeightM * (0.92 + rng() * 0.22);
  const baseRadius = species.trunkRadiusM * (0.92 + rng() * 0.16);
  const segs = 14;
  const sides = 7;

  // Very tall slender slightly curved palm trunk (authentic Washingtonia from photos 2 & 3)
  const bendDirAng = rng() * Math.PI * 2;
  const bendMag = 0.55 + rng() * 0.95;
  const points: Vec3[] = [];
  const radii: number[] = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const curve = Math.sin(t * Math.PI * 0.85) * bendMag * t;
    points.push({
      x: Math.cos(bendDirAng) * curve,
      y: height * t,
      z: Math.sin(bendDirAng) * curve,
    });
    const taper = 1.0 - 0.30 * t;
    const flare = i === 0 ? 1.32 : 1.0;
    radii.push(baseRadius * flare * taper);
  }

  const ringMod = (segIdx: number) => (segIdx > 0 && segIdx < segs ? (segIdx % 2 === 0 ? 1.07 : 0.97) : 1.0);
  builder.addTube(
    points,
    radii,
    sides,
    species.barkColor,
    0.58,
    0.86,
    0.0,
    0.38,
    true,
    ringMod,
    0,
    { uvMode: 'palm', uvSeam: true, barkStyle: 'palm', rootContactAo: true }
  );

  const crownBase = points[points.length - 1];
  const crownTop: Vec3 = { x: crownBase.x, y: crownBase.y + 0.65, z: crownBase.z };
  builder.addTube(
    [crownBase, crownTop],
    [baseRadius * 0.78, baseRadius * 0.50],
    6,
    [0.36, 0.29, 0.19],
    0.66,
    0.88,
    0.38,
    0.46,
    true,
    undefined,
    1
  );

  const frondUv = getFoliageAtlasUvRect(species.leafSlot);
  const [u0, v0, u1, v1] = frondUv;

  const emitFanFrond = (target: TreeMeshBuilder, frond: RecordedFrondArc, segCount: number): void => {
    const [fu0, fv0, fu1, fv1] = frond.uvRect;
    let prevL = -1;
    let prevR = -1;
    for (let s = 0; s <= segCount; s++) {
      const t = s / segCount;
      const dist = t * frond.fLen;
      const archY = frond.originY + frond.lift * t - frond.droop * t * t;
      const widthEnv = (0.28 + 0.72 * Math.sin(Math.pow(t, 0.62) * Math.PI * 0.92)) * frond.frondWidth * 0.5;
      const vDrop = widthEnv * 0.18;
      const cx = frond.originX + frond.dirX * dist;
      const cz = frond.originZ + frond.dirZ * dist;
      const ww = 0.44 + t * 0.48;
      const vUv = fv0 + (fv1 - fv0) * t;
      const nx = frond.dirX * 0.25;
      const ny = frond.droop > 2.2 ? -0.25 : 0.92;
      const nz = frond.dirZ * 0.25;
      const nLen = Math.hypot(nx, ny, nz) || 1;

      const li = target.addVertex(
        cx - frond.sideX * widthEnv,
        archY - vDrop,
        cz - frond.sideZ * widthEnv,
        nx / nLen, ny / nLen, nz / nLen,
        fu0, vUv,
        frond.cr, frond.cg, frond.cb,
        ww, 1.0
      );
      const ri = target.addVertex(
        cx + frond.sideX * widthEnv,
        archY - vDrop,
        cz + frond.sideZ * widthEnv,
        nx / nLen, ny / nLen, nz / nLen,
        fu1, vUv,
        frond.cr, frond.cg, frond.cb,
        ww, 1.0
      );
      if (s > 0) {
        target.addTri(prevL, prevR, li);
        target.addTri(prevR, ri, li);
      }
      prevL = li;
      prevR = ri;
    }
  };

  // Signature shaggy dry golden-brown frond skirt ("barba seca") hanging beneath the green crown
  const skirtCount = 12;
  for (let i = 0; i < skirtCount; i++) {
    const az = (i / skirtCount) * Math.PI * 2 + (rng() - 0.5) * 0.18;
    const dirX = Math.cos(az);
    const dirZ = Math.sin(az);
    const tierDrop = i % 2 === 0 ? 0.0 : -0.52;
    const shade = 0.84 + rng() * 0.22;
    const arc: RecordedFrondArc = {
      dirX,
      dirZ,
      sideX: -dirZ,
      sideZ: dirX,
      originX: crownBase.x + dirX * (baseRadius * 0.64),
      originY: crownBase.y + 0.16 + tierDrop,
      originZ: crownBase.z + dirZ * (baseRadius * 0.64),
      lift: 0.18,
      droop: 2.08 + rng() * 0.48,
      fLen: 1.02 + rng() * 0.22,
      frondWidth: 1.04,
      cr: 0.55 * shade,
      cg: 0.44 * shade,
      cb: 0.30 * shade,
      uvRect: [u0, v0, u1, v1],
    };
    builder.recordedFronds.push(arc);
    emitFanFrond(builder, arc, 3);
  }

  // Compact circular fan crown radiating upward & outward above the dry skirt
  const fanCount = 14;
  for (let f = 0; f < fanCount; f++) {
    const tier = f < 5 ? 0 : f < 10 ? 1 : 2;
    const az = (f / fanCount) * Math.PI * 2 + (rng() - 0.5) * 0.30;
    const dirX = Math.cos(az);
    const dirZ = Math.sin(az);
    const lift = tier === 0 ? 2.10 : tier === 1 ? 1.15 : 0.35;
    const droop = tier === 0 ? 0.72 : tier === 1 ? 1.18 : 1.55;
    const fLen = species.leafCardSizeM * (tier === 0 ? 0.86 : tier === 1 ? 1.0 : 0.92);
    const shade = (tier === 0 ? 1.06 : tier === 1 ? 0.96 : 0.84) * (0.93 + rng() * 0.14);
    const arc: RecordedFrondArc = {
      dirX,
      dirZ,
      sideX: -dirZ,
      sideZ: dirX,
      originX: crownTop.x,
      originY: crownTop.y,
      originZ: crownTop.z,
      lift,
      droop,
      fLen,
      frondWidth: 1.52,
      cr: species.leafColor[0] * shade,
      cg: species.leafColor[1] * shade,
      cb: species.leafColor[2] * shade,
      uvRect: [u0, v0, u1, v1],
    };
    builder.recordedFronds.push(arc);
    emitFanFrond(builder, arc, 3);
  }

  const lod0 = builder.finalize();
  const lod0Meta = builder.lastFinalizeMeta!;

  const lod1Builder = new TreeMeshBuilder(false);
  const trunkTube = builder.recordedTubes[0];
  const trunkSub = subsamplePolyline(trunkTube.points, trunkTube.radii, 6);
  lod1Builder.addTube(
    trunkSub.points,
    trunkSub.radii,
    5,
    trunkTube.baseColor,
    trunkTube.aoStart,
    trunkTube.aoEnd,
    trunkTube.windStart,
    trunkTube.windEnd,
    trunkTube.capEnd,
    undefined,
    -1,
    { uvMode: 'palm', uvSeam: true, barkStyle: 'palm' }
  );
  const shaftTube = builder.recordedTubes[1];
  lod1Builder.addTube(
    shaftTube.points,
    shaftTube.radii,
    4,
    shaftTube.baseColor,
    shaftTube.aoStart,
    shaftTube.aoEnd,
    shaftTube.windStart,
    shaftTube.windEnd,
    shaftTube.capEnd
  );
  for (let f = 0; f < builder.recordedFronds.length; f++) {
    emitFanFrond(lod1Builder, builder.recordedFronds[f], 2);
  }
  const lod1 = lod1Builder.finalize(lod0Meta);

  return { lod0, lod1 };
}

function generateAraucariaTreePair(
  species: TreeSpeciesParams,
  seed: number
): { lod0: RawTreeGeometryData; lod1: RawTreeGeometryData } {
  const rng = createSeededRng(seed);
  const builder = new TreeMeshBuilder(true);

  const height = species.trunkHeightM * (0.94 + rng() * 0.22);
  const baseRadius = species.trunkRadiusM * (0.92 + rng() * 0.16);
  const segs = 10;
  const sides = 7;

  // Smooth straight tapered conifer trunk (zero screw/ring artifacts!)
  const leanX = (rng() - 0.5) * 0.035;
  const leanZ = (rng() - 0.5) * 0.035;
  const points: Vec3[] = [];
  const radii: number[] = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    points.push({
      x: leanX * height * t + Math.sin(t * Math.PI) * 0.08,
      y: height * t,
      z: leanZ * height * t,
    });
    const flare = 1 + 0.34 * Math.exp(-t * 9.0);
    const taper = 1 - 0.80 * t;
    radii.push(Math.max(0.04, baseRadius * flare * taper));
  }

  builder.addTube(
    points,
    radii,
    sides,
    species.barkColor,
    0.58,
    0.90,
    0.0,
    0.22,
    true,
    undefined,
    0,
    { uvMode: 'broadleaf', uvSeam: true, barkStyle: 'urapan', rootContactAo: true }
  );

  // Horizontal tiered whorls of slightly upturned branches forming a conical Norfolk pine silhouette
  const whorlCount = 8;
  const tips: BranchTip[] = [];
  const startFrac = 0.34;
  const endFrac = 0.96;

  for (let w = 0; w < whorlCount; w++) {
    const wt = w / (whorlCount - 1);
    const hFrac = startFrac + (endFrac - startFrac) * wt;
    const fIdx = hFrac * segs;
    const i0 = Math.min(segs - 1, Math.floor(fIdx));
    const localT = fIdx - i0;
    const pA = points[i0];
    const pB = points[i0 + 1];
    const origin: Vec3 = {
      x: pA.x + (pB.x - pA.x) * localT,
      y: pA.y + (pB.y - pA.y) * localT,
      z: pA.z + (pB.z - pA.z) * localT,
    };
    const trunkRHere = radii[i0] + (radii[i0 + 1] - radii[i0]) * localT;

    // Wide lower whorls tapering cleanly toward conical tip
    const tierReach = (3.45 * (1 - wt * 0.74) + 0.45) * (0.94 + rng() * 0.14);
    const armCount = w >= whorlCount - 2 ? 4 : 5;
    const azOffset = w * 0.68 + rng() * 0.35;

    for (let a = 0; a < armCount; a++) {
      const az = azOffset + (a / armCount) * Math.PI * 2 + (rng() - 0.5) * 0.22;
      const dx = Math.cos(az);
      const dz = Math.sin(az);
      const b0: Vec3 = { x: origin.x, y: origin.y, z: origin.z };
      const b1: Vec3 = {
        x: origin.x + dx * (tierReach * 0.55),
        y: origin.y - 0.14 + wt * 0.18,
        z: origin.z + dz * (tierReach * 0.55),
      };
      const b2: Vec3 = {
        x: origin.x + dx * tierReach,
        y: origin.y + 0.28 + wt * 0.22,
        z: origin.z + dz * tierReach,
      };
      const bRad = Math.max(0.025, trunkRHere * 0.36);
      builder.addTube(
        [b0, b1, b2],
        [bRad, bRad * 0.62, bRad * 0.28],
        4,
        species.barkColor,
        0.70,
        0.88,
        0.08 + wt * 0.12,
        0.38,
        true,
        undefined,
        w % 2 === 0 ? 1 : -1
      );

      // Needle pads placed along mid and outer upturned tips for lush tiered rings
      tips.push({ pos: b1, dir: { x: dx, y: 0.35, z: dz }, level: 2, radius: bRad * 0.6 });
      tips.push({ pos: b2, dir: { x: dx, y: 0.52, z: dz }, level: 2, radius: bRad * 0.3 });
    }
  }
  // Conical leader apex tip
  tips.push({ pos: { x: points[segs].x, y: points[segs].y + 0.25, z: points[segs].z }, dir: { x: 0, y: 1, z: 0 }, level: 2, radius: 0.05 });

  const woodTris = builder.triCount;
  const maxLeafCards = Math.max(0, Math.floor((species.lod0MaxTris - woodTris) / 2));
  const targetCards = Math.min(maxLeafCards, species.leafDensity);
  const perTip = Math.floor(targetCards / Math.max(1, tips.length));
  let rem = targetCards - perTip * tips.length;

  for (let i = 0; i < tips.length; i++) {
    const nCards = perTip + (rem > 0 ? 1 : 0);
    if (rem > 0) rem--;
    if (nCards <= 0) continue;
    addRandomLeafCardsAroundTip(builder, tips[i], nCards, species.leafCardSizeM, 0.72, species, rng);
  }

  const lod0 = builder.finalize();
  const lod0Meta = builder.lastFinalizeMeta!;

  const lod1Builder = new TreeMeshBuilder(false);
  emitDerivedSkeleton(lod1Builder, builder.recordedTubes, species.lod1MaxTris, 220, 5, 3, 2);
  const remainingLeafCards = Math.max(1, Math.floor((species.lod1MaxTris - lod1Builder.triCount) / 2));
  emitClusteredLeafCards(lod1Builder, builder.recordedCards, lod0Meta, remainingLeafCards, 1.05);
  const lod1 = lod1Builder.finalize(lod0Meta);

  return { lod0, lod1 };
}

/**
 * Generates a manicured Medellín *Duranta erecta* ("duranta dorada") park shrub:
 * - Centered grounded woody stem (`y = 0`, `windWeight = 0`) with 4 internal scaffold twigs
 * - Crisp pruned rounded-cushion dome silhouette (flat-trimmed base, smooth oblate crown)
 * - Dense two-tone foliage: deep emerald shaded interior & sunlit golden-lime sheared outer shell
 */
function generateDurantaShrubPair(
  species: TreeSpeciesParams,
  seed: number
): { lod0: RawTreeGeometryData; lod1: RawTreeGeometryData } {
  const rng = createSeededRng(seed);
  const builder = new TreeMeshBuilder(true);
  const barkSeed = rng() * Math.PI * 2;
  const leafUv = getFoliageAtlasUvRect(species.leafSlot);

  // Full, lush manicured mound sized to completely fill the 0.54 m radius planter bed (`matera`)
  const sizeScale = 0.95 + rng() * 0.10;
  const domeR = 0.38 * sizeScale;
  const domeH = 0.94 * sizeScale; // crown top ~1.00..1.10 m, outer diameter ~1.14..1.24 m at scale 1.0
  const domeCenterY = domeH * 0.34;
  const domeRy = domeH * 0.66;

  // 1) Centered internal woody stem anchored at y = 0 (kept completely enclosed by foliage for clean grounding & impostor centering)
  const stemH = domeCenterY + 0.08;
  const stemR = species.trunkRadiusM * (0.94 + rng() * 0.10);
  const stemPts: Vec3[] = [
    { x: 0, y: 0, z: 0 },
    { x: 0, y: stemH * 0.45, z: 0 },
    { x: 0, y: stemH * 0.80, z: 0 },
    { x: 0, y: stemH, z: 0 },
  ];
  const stemRadii = [stemR * 1.16, stemR * 0.95, stemR * 0.78, stemR * 0.62];
  builder.addTube(
    stemPts,
    stemRadii,
    6,
    species.barkColor,
    0.46,
    0.68,
    0.0,
    0.06,
    true,
    undefined,
    0,
    { uvMode: 'broadleaf', uvSeam: false, barkSeed, barkStyle: 'shrub', rootContactAo: true }
  );

  // 4 short internal woody ribs hidden deep inside the foliage mound
  const twigAzBase = rng() * Math.PI * 2;
  for (let i = 0; i < 4; i++) {
    const az = twigAzBase + (i / 4) * Math.PI * 2;
    const dx = Math.cos(az);
    const dz = Math.sin(az);
    const p0: Vec3 = { x: 0, y: stemH * 0.62, z: 0 };
    const p1: Vec3 = { x: dx * domeR * 0.36, y: domeCenterY + domeRy * 0.14, z: dz * domeR * 0.36 };
    builder.addTube(
      [p0, p1],
      [stemR * 0.44, stemR * 0.22],
      3,
      species.barkColor,
      0.52,
      0.66,
      0.04,
      0.10,
      true,
      undefined,
      -1
    );
  }

  // Helper to orient a tangent leaf card against a local outward surface normal with mild organic roll
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const innerCol: [number, number, number] = [0.12, 0.32, 0.09];
  const midCol: [number, number, number] = species.leafColor as [number, number, number];
  const tipCol: [number, number, number] = (species.flowerColor ?? [0.56, 0.74, 0.17]) as [number, number, number];

  const emitOrientedCard = (
    target: TreeMeshBuilder,
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    halfW: number,
    halfH: number,
    colR: number,
    colG: number,
    colB: number,
    windW: number,
    tiltJitter: number
  ): void => {
    const dir = normalizeVec3({
      x: nx + (rng() - 0.5) * tiltJitter,
      y: ny + (rng() - 0.5) * tiltJitter,
      z: nz + (rng() - 0.5) * tiltJitter,
    });
    const basis = buildOrthonormalBasis(dir);
    const roll = rng() * Math.PI * 2;
    const cr = Math.cos(roll);
    const sr = Math.sin(roll);
    const ux = basis.right.x * cr + basis.forward.x * sr;
    const uy = basis.right.y * cr + basis.forward.y * sr;
    const uz = basis.right.z * cr + basis.forward.z * sr;
    const vx = -basis.right.x * sr + basis.forward.x * cr;
    const vy = -basis.right.y * sr + basis.forward.y * cr;
    const vz = -basis.right.z * sr + basis.forward.z * cr;

    const shade = 0.90 + rng() * 0.18;
    const vertReach = Math.abs(uy) * halfW + Math.abs(vy) * halfH;
    const safeY = Math.max(vertReach + 0.005, py);
    target.addLeafQuad(
      px,
      safeY,
      pz,
      ux,
      uy,
      uz,
      vx,
      vy,
      vz,
      halfW,
      halfH,
      leafUv,
      colR * shade,
      colG * shade,
      colB * shade,
      windW
    );
  };

  const emitShellCard = (
    target: TreeMeshBuilder,
    nx: number,
    ny: number,
    nz: number,
    rFrac: number,
    halfW: number,
    halfH: number,
    colR: number,
    colG: number,
    colB: number,
    windW: number,
    tiltJitter: number
  ): void => {
    // Broad ground-hugging cushion profile (flared skirt covering the whole planter rim, plump rounded top)
    const squashY = ny < 0 ? 0.56 : 1.0;
    const horizBoost = ny < 0.05 ? 1.06 : 1.0 + 0.08 * (1 - ny * ny);
    const px = nx * domeR * rFrac * horizBoost;
    const py = Math.max(0.05, domeCenterY + ny * domeRy * rFrac * squashY);
    const pz = nz * domeR * rFrac * horizBoost;
    // Lower skirt tilts softly outward/upward so cards reach closer to the soil without clipping below y = 0
    const dirY = ny < -0.15 ? 0.25 + (ny + 0.15) * 0.2 : ny;
    emitOrientedCard(target, px, py, pz, nx, dirY, nz, halfW, halfH, colR, colG, colB, windW, tiltJitter);
  };

  const populateDomeFoliage = (
    target: TreeMeshBuilder,
    innerCount: number,
    outerCount: number,
    skirtCount: number,
    cardScale: number
  ): void => {
    // Ground-hugging outer skirt ring hiding the entire base & trunk down to the planter turf
    const skirtAz0 = rng() * Math.PI * 2;
    for (let i = 0; i < skirtCount; i++) {
      const az = skirtAz0 + (i / skirtCount) * Math.PI * 2 + (rng() - 0.5) * 0.12;
      const radial = domeR * (0.48 + (i % 2) * 0.24 + rng() * 0.06);
      const px = Math.cos(az) * radial;
      const pz = Math.sin(az) * radial;
      const py = 0.06 + rng() * 0.08;
      const cardHalf = species.leafCardSizeM * cardScale * (0.56 + rng() * 0.10);
      emitOrientedCard(
        target,
        px,
        py,
        pz,
        Math.cos(az) * 0.30,
        1.0,
        Math.sin(az) * 0.30,
        cardHalf,
        cardHalf * 0.96,
        innerCol[0] * 1.15,
        innerCol[1] * 1.18,
        innerCol[2] * 1.05,
        0.41,
        0.18
      );
    }

    for (let i = 0; i < innerCount; i++) {
      const t = (i + 0.5) / innerCount;
      const ny = 1 - 2 * t;
      const ringR = Math.sqrt(Math.max(0, 1 - ny * ny));
      const theta = goldenAngle * i + 0.5;
      const nx = Math.cos(theta) * ringR;
      const nz = Math.sin(theta) * ringR;
      const rFrac = 0.50 + rng() * 0.22;
      const cardHalf = species.leafCardSizeM * cardScale * (0.62 + rng() * 0.12);
      emitShellCard(target, nx, ny, nz, rFrac, cardHalf, cardHalf * 0.95, innerCol[0], innerCol[1], innerCol[2], 0.42, 0.42);
    }

    for (let i = 0; i < outerCount; i++) {
      const t = (i + 0.5) / outerCount;
      const ny = 1 - 2 * t;
      const ringR = Math.sqrt(Math.max(0, 1 - ny * ny));
      const theta = goldenAngle * i;
      const nx = Math.cos(theta) * ringR;
      const nz = Math.sin(theta) * ringR;
      // Tight manicured radius envelope (±3%)
      const rFrac = 0.94 + rng() * 0.06;
      const cardHalf = species.leafCardSizeM * cardScale * (0.52 + rng() * 0.10);

      // Classic Duranta Dorada gradient: emerald shaded skirt -> golden-lime sunlit clipped crown
      const sunLift = Math.max(0, Math.min(1, (ny + 0.52) / 1.42 + (rng() - 0.5) * 0.16));
      const mixA = Math.max(0, Math.min(1, sunLift * 1.15));
      const cr = innerCol[0] * (1 - mixA) + (midCol[0] * 0.45 + tipCol[0] * 0.55) * mixA;
      const cg = innerCol[1] * (1 - mixA) + (midCol[1] * 0.45 + tipCol[1] * 0.55) * mixA;
      const cb = innerCol[2] * (1 - mixA) + (midCol[2] * 0.45 + tipCol[2] * 0.55) * mixA;
      const tipBoost = Math.max(0, (ny - 0.15) * 0.42);
      const windW = 0.43 + Math.max(0, ny) * 0.08;
      emitShellCard(
        target,
        nx,
        ny,
        nz,
        rFrac,
        cardHalf,
        cardHalf * 0.92,
        Math.min(1, cr * (1 - tipBoost) + tipCol[0] * tipBoost),
        Math.min(1, cg * (1 - tipBoost) + tipCol[1] * tipBoost),
        Math.min(1, cb * (1 - tipBoost) + tipCol[2] * tipBoost),
        windW,
        0.24
      );
    }
  };

  // 2) Dense LOD0 manicured foliage (ground-hugging skirt + solid core + golden-lime outer shell)
  populateDomeFoliage(builder, 68, 224, 32, 1.0);

  const lod0 = builder.finalize();
  const lod0Meta = builder.lastFinalizeMeta!;

  // 3) Derived LOD1 keeping the exact full stem-free mound silhouette strictly under 500 tris
  const lod1Builder = new TreeMeshBuilder(false);
  emitDerivedSkeleton(lod1Builder, builder.recordedTubes, species.lod1MaxTris, 64, 5, 3, 1);
  const maxLod1Cards = Math.max(1, Math.floor((species.lod1MaxTris - lod1Builder.triCount) / 2));
  const lod1Skirt = Math.min(24, Math.floor(maxLod1Cards * 0.12));
  const lod1Inner = Math.min(22, Math.floor(maxLod1Cards * 0.11));
  const lod1Outer = Math.max(1, maxLod1Cards - lod1Skirt - lod1Inner);
  populateDomeFoliage(lod1Builder, lod1Inner, lod1Outer, lod1Skirt, 1.05);
  const lod1 = lod1Builder.finalize(lod0Meta);

  return { lod0, lod1 };
}

export function generateTreeModel(modelIndex: number): GeneratedTreeModel {
  const { species, variantIndex, seed } = getTreeModelMeta(modelIndex);
  const pair =
    species.kind === 'palm'
      ? generatePalmTreePair(species, seed)
      : species.kind === 'fan_palm'
        ? generateFanPalmTreePair(species, seed)
        : species.kind === 'araucaria'
          ? generateAraucariaTreePair(species, seed)
          : species.kind === 'guadua'
            ? generateGuaduaClumpPair(species, seed)
            : species.id === 'duranta'
              ? generateDurantaShrubPair(species, seed)
              : generateRecursiveTreePair(species, seed);

  return {
    modelIndex,
    speciesId: species.id,
    displayName: species.displayName,
    variantIndex,
    seed,
    lod0: pair.lod0,
    lod1: pair.lod1,
  };
}

export function generateAllTreeModels(): GeneratedTreeModel[] {
  const models: GeneratedTreeModel[] = new Array(TREE_MODEL_COUNT);
  for (let i = 0; i < TREE_MODEL_COUNT; i++) {
    models[i] = generateTreeModel(i);
  }
  return models;
}

export function buildTreeBufferGeometry(raw: RawTreeGeometryData): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(raw.positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(raw.normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(raw.uvs, 2));
  geo.setAttribute('color', new THREE.BufferAttribute(raw.colors, 3));
  geo.setAttribute('aWindWeight', new THREE.BufferAttribute(raw.windWeights, 1));
  geo.setAttribute('aIsLeaf', new THREE.BufferAttribute(raw.isLeaf, 1));
  geo.setIndex(new THREE.BufferAttribute(raw.indices, 1));
  geo.boundingBox = new THREE.Box3(
    new THREE.Vector3(raw.bboxMin[0], raw.bboxMin[1], raw.bboxMin[2]),
    new THREE.Vector3(raw.bboxMax[0], raw.bboxMax[1], raw.bboxMax[2])
  );
  const cx = (raw.bboxMin[0] + raw.bboxMax[0]) * 0.5;
  const cy = (raw.bboxMin[1] + raw.bboxMax[1]) * 0.5;
  const cz = (raw.bboxMin[2] + raw.bboxMax[2]) * 0.5;
  const rad = Math.hypot(raw.bboxMax[0] - cx, raw.bboxMax[1] - cy, raw.bboxMax[2] - cz);
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(cx, cy, cz), Math.max(0.5, rad));
  return geo;
}
