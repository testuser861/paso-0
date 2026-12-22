import * as THREE from 'three';
import {
  SOLID_WOOD_ATLAS_SLOT,
  TREE_MODEL_COUNT,
  createSeededRng,
  getTreeModelMeta,
  type TreeSpeciesId,
  type TreeSpeciesParams,
} from './treeSpecies';
import { getFoliageAtlasUvRect } from './treeTextures';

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

class TreeMeshBuilder {
  positions: number[] = [];
  normals: number[] = [];
  uvs: number[] = [];
  colors: number[] = [];
  windWeights: number[] = [];
  isLeaf: number[] = [];
  indices: number[] = [];
  private readonly woodUv: [number, number, number, number];
  private readonly woodCenterU: number;
  private readonly woodCenterV: number;

  constructor() {
    this.woodUv = getFoliageAtlasUvRect(SOLID_WOOD_ATLAS_SLOT);
    this.woodCenterU = (this.woodUv[0] + this.woodUv[2]) * 0.5;
    this.woodCenterV = (this.woodUv[1] + this.woodUv[3]) * 0.5;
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
   * Uses parallel-transport-style frames so tubes never twist or pinch.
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
    ringMod?: (segIdx: number) => number
  ): void {
    if (points.length < 2 || sides < 3) return;

    const rings: number[][] = [];
    let refX = 1;
    let refY = 0;
    let refZ = 0;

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

      // Choose orthogonal reference vector stable across segments
      if (i === 0) {
        if (Math.abs(ty) > 0.92) {
          refX = 1;
          refY = 0;
          refZ = 0;
        } else {
          refX = 0;
          refY = 1;
          refZ = 0;
        }
      }
      // Project ref perpendicular to tangent: sideA = normalize(cross(tangent, ref))
      let ax = ty * refZ - tz * refY;
      let ay = tz * refX - tx * refZ;
      let az = tx * refY - ty * refX;
      let aLen = Math.hypot(ax, ay, az);
      if (aLen < 1e-4) {
        ax = Math.abs(tx) < 0.9 ? 1 : 0;
        ay = Math.abs(tx) < 0.9 ? 0 : 1;
        az = 0;
        const cx = ty * az - tz * ay;
        const cy = tz * ax - tx * az;
        const cz = tx * ay - ty * ax;
        aLen = Math.hypot(cx, cy, cz) || 1;
        ax = cx / aLen;
        ay = cy / aLen;
        az = cz / aLen;
      } else {
        ax /= aLen;
        ay /= aLen;
        az /= aLen;
      }
      // sideB = cross(tangent, sideA)
      const bx = ty * az - tz * ay;
      const by = tz * ax - tx * az;
      const bz = tx * ay - ty * ax;
      // Keep transport smooth
      refX = bx;
      refY = by;
      refZ = bz;

      const t = i / (points.length - 1);
      const rMod = ringMod ? ringMod(i) : 1.0;
      const rad = Math.max(0.012, radii[i] * rMod);
      const ao = aoStart + (aoEnd - aoStart) * t;
      const ww = p.y <= 0.16 && i === 0 ? 0.0 : windStart + (windEnd - windStart) * t;
      const cr = Math.min(1, baseColor[0] * ao);
      const cg = Math.min(1, baseColor[1] * ao);
      const cb = Math.min(1, baseColor[2] * ao);

      const ring: number[] = [];
      for (let s = 0; s < sides; s++) {
        const ang = (s / sides) * Math.PI * 2;
        const c = Math.cos(ang);
        const sn = Math.sin(ang);
        const nx = ax * c + bx * sn;
        const ny = ay * c + by * sn;
        const nz = az * c + bz * sn;
        ring.push(
          this.addVertex(
            p.x + nx * rad,
            p.y + ny * rad,
            p.z + nz * rad,
            nx,
            ny,
            nz,
            this.woodCenterU,
            this.woodCenterV,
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
        const sNext = (s + 1) % sides;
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
        this.woodCenterU,
        this.woodCenterV,
        baseColor[0] * aoEnd,
        baseColor[1] * aoEnd,
        baseColor[2] * aoEnd,
        windEnd,
        0.0
      );
      const lastRing = rings[rings.length - 1];
      for (let s = 0; s < sides; s++) {
        this.addTri(lastRing[s], lastRing[(s + 1) % sides], topCenter);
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
  }

  /**
   * Computes bounding box, crown center/radius, grounds min Y near 0,
   * blends leaf normals toward crown radial direction (factor 0.75),
   * and applies fake vertex AO darkening inside/under the crown.
   */
  finalize(): RawTreeGeometryData {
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

    // Ground the tree using trunk/culm base so low-hanging leaves never lift the root off y = 0
    const groundRefY = Number.isFinite(woodMinY) ? woodMinY : minY;
    const yShift = groundRefY < -0.1 || groundRefY > 0.05 ? -groundRefY : 0;
    if (yShift !== 0) {
      for (let i = 0; i < vCount; i++) {
        this.positions[i * 3 + 1] += yShift;
      }
      minY += yShift;
      maxY += yShift;
    }

    // Compute crown center from leaf vertices
    let ccx = 0;
    let ccy = 0;
    let ccz = 0;
    let leafVerts = 0;
    let leafMinY = Infinity;
    let leafMaxY = -Infinity;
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

    let crownRadius = 0.5;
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

        // Requirement 2: normalize(lerp(cardNormal, dirFromCrownCenter, 0.75))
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
    spread = Math.min(1.22, angleRad * (level === 1 ? 1.05 : 1.15));
    upLift = level === 1 ? 0.18 : 0.06;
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
    const cy = Math.max(minCenterY, tip.pos.y + oy);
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

    const isFlower = flowerUv !== null && rng() < flowerRatio;
    const uv = isFlower ? flowerUv! : leafUv;
    const shade = 0.88 + rng() * 0.20;
    const baseR = isFlower ? 0.98 * shade : species.leafColor[0] * shade;
    const baseG = isFlower ? 0.98 * shade : species.leafColor[1] * shade;
    const baseB = isFlower ? 0.96 * shade : species.leafColor[2] * shade;

    const windWeight = Math.min(1.0, 0.68 + 0.10 * tip.level + rng() * 0.14);

    builder.addLeafQuad(cx, cy, cz, ux, uy, uz, vx, vy, vz, halfW, halfH, uv, baseR, baseG, baseB, windWeight);
  }
}

function generateRecursiveTree(
  species: TreeSpeciesParams,
  seed: number,
  isLod1: boolean
): RawTreeGeometryData {
  const rng = createSeededRng(seed);
  const builder = new TreeMeshBuilder();
  const isShrub = species.kind === 'shrub';

  const variantHeightScale = 0.90 + rng() * 0.22;
  const trunkH = species.trunkHeightM * variantHeightScale;
  const trunkR = species.trunkRadiusM * (0.90 + rng() * 0.20);
  const maxLevels = isLod1 ? 1 : species.levels;
  const trunkSides = isLod1 ? 5 : 7;
  const trunkSegs = isLod1 ? 2 : isShrub ? 2 : 4;

  // Trunk with slight natural curve & grounded root flare
  const leanX = (rng() - 0.5) * (isShrub ? 0.22 : 0.12);
  const leanZ = (rng() - 0.5) * (isShrub ? 0.22 : 0.12);
  const startDir = normalizeVec3({ x: leanX, y: 1.0, z: leanZ });
  const trunkPath = makeCurvedBranchPoints(
    { x: 0, y: 0, z: 0 },
    startDir,
    trunkH,
    trunkSegs,
    species.curvature * 0.45,
    0.02,
    rng
  );
  const trunkRadii: number[] = [];
  for (let i = 0; i <= trunkSegs; i++) {
    const t = i / trunkSegs;
    const flare = i === 0 ? 1.24 : 1.0;
    trunkRadii.push(trunkR * flare * (1 - 0.26 * t));
  }
  builder.addTube(trunkPath.points, trunkRadii, trunkSides, species.barkColor, 0.56, 0.86, 0.0, 0.14, true);

  const tips: BranchTip[] = [];

  const growBranch = (
    origin: Vec3,
    parentDir: Vec3,
    parentLen: number,
    parentRad: number,
    level: number,
    windParent: number
  ): void => {
    const count =
      level === 1 && !isShrub
        ? species.branchesPerLevel + (rng() < 0.45 ? 1 : 0)
        : Math.max(2, species.branchesPerLevel - (level >= 3 && !isLod1 ? 1 : 0));

    // For columnar/urapán add a slight central leader
    const totalCount = level === 1 && species.crownShape === 'columnar' ? count + 1 : count;

    for (let i = 0; i < totalCount; i++) {
      const isLeader = level === 1 && species.crownShape === 'columnar' && i === totalCount - 1;
      const az = (i / Math.max(1, count)) * Math.PI * 2 + (rng() - 0.5) * 0.72;
      const branchDir = isLeader
        ? normalizeVec3({
            x: parentDir.x * 0.65 + (rng() - 0.5) * 0.22,
            y: 1.0,
            z: parentDir.z * 0.65 + (rng() - 0.5) * 0.22,
          })
        : shapeBranchDirection(
            parentDir,
            az,
            species.branchAngleRad * (0.85 + rng() * 0.34),
            species.crownShape,
            level
          );

      // Embed branch origin slightly inside parent so joins never show gaps
      const embed = parentRad * 0.28;
      const startPt: Vec3 = {
        x: origin.x - branchDir.x * embed,
        y: origin.y - branchDir.y * embed,
        z: origin.z - branchDir.z * embed,
      };
      const len = parentLen * species.lengthDecay * (0.84 + rng() * 0.32) * (isLeader ? 1.25 : 1.0);
      const radStart = Math.max(0.018, parentRad * species.radiusDecay * (0.9 + rng() * 0.16));
      const radEnd = Math.max(0.012, radStart * 0.58);
      const sides = isLod1 ? 4 : level <= 2 ? 5 : 3;
      const segs = isLod1 ? 1 : level === 1 ? 3 : level === 2 ? 2 : 1;

      const path = makeCurvedBranchPoints(
        startPt,
        branchDir,
        len,
        segs,
        species.curvature * (0.75 + 0.22 * level),
        species.gravity * (0.5 + 0.25 * level),
        rng
      );
      const radii: number[] = [];
      for (let s = 0; s <= segs; s++) {
        radii.push(radStart + (radEnd - radStart) * (s / segs));
      }
      const windEnd = Math.min(0.62, windParent + 0.13);
      const aoStart = Math.min(0.95, 0.72 + level * 0.06);
      const aoEnd = Math.min(1.0, aoStart + 0.12);
      builder.addTube(path.points, radii, sides, species.barkColor, aoStart, aoEnd, windParent, windEnd, true);

      const endPt = path.points[path.points.length - 1];
      if (level >= maxLevels) {
        tips.push({ pos: endPt, dir: path.endDir, level, radius: radEnd });
        // Also populate mid-branch cluster on wide/dense canopies
        if (!isLod1 && (species.crownShape === 'umbrella' || species.id === 'mango') && path.points.length >= 2) {
          tips.push({ pos: path.points[Math.floor(path.points.length * 0.5)], dir: path.endDir, level, radius: radStart });
        }
      } else {
        // Optional lateral spur for richer silhouette at level 1
        if (level === 1 && !isLod1 && species.crownShape === 'columnar' && path.points.length >= 3) {
          tips.push({ pos: path.points[1], dir: path.endDir, level: 2, radius: radStart });
        }
        growBranch(endPt, path.endDir, len, radEnd, level + 1, windEnd);
      }
    }
  };

  const trunkTop = trunkPath.points[trunkPath.points.length - 1];
  const baseBranchLen = isShrub
    ? 0.95 * variantHeightScale
    : trunkH * (species.crownShape === 'umbrella' ? 0.96 : species.crownShape === 'columnar' ? 0.78 : 0.85);
  growBranch(trunkTop, trunkPath.endDir, baseBranchLen, trunkRadii[trunkRadii.length - 1], 1, 0.14);

  // Add secondary lower trunk side branches on tall columnar urapán / shrub fullness
  if (species.crownShape === 'columnar' && trunkPath.points.length >= 3) {
    const midPt = trunkPath.points[Math.floor(trunkPath.points.length * 0.68)];
    const midR = trunkRadii[Math.floor(trunkRadii.length * 0.68)];
    growBranch(midPt, trunkPath.endDir, baseBranchLen * 0.78, midR * 0.76, 1, 0.10);
  }
  if (isShrub) {
    tips.push({ pos: { x: 0, y: trunkH * 1.4, z: 0 }, dir: { x: 0, y: 1, z: 0 }, level: 2, radius: 0.05 });
  }

  // Distribute leaf cards across branch tips while strictly honoring triangle budgets
  const tipCount = Math.max(1, tips.length);
  const woodTris = builder.triCount;
  const maxAllowedLeafTris = Math.max(0, species.lod0MaxTris - woodTris);
  const maxLeafCards = isLod1
    ? Math.max(0, Math.floor((species.lod1MaxTris - woodTris) / 2))
    : Math.max(0, Math.floor(maxAllowedLeafTris / 2));

  const targetCards = isLod1
    ? Math.min(maxLeafCards, Math.max(16, Math.round(species.leafDensity * 0.22)))
    : Math.min(maxLeafCards, species.leafDensity);

  const cardsPerTipBase = Math.floor(targetCards / tipCount);
  let remainder = targetCards - cardsPerTipBase * tipCount;
  const cardSize = isLod1 ? species.leafCardSizeM * 2.45 : species.leafCardSizeM;
  const spreadRadius = isLod1
    ? Math.max(0.8, species.leafCardSizeM * 0.85)
    : isShrub
      ? 0.45
      : species.crownShape === 'umbrella'
        ? 1.55
        : 1.18;

  for (let i = 0; i < tipCount; i++) {
    const nCards = cardsPerTipBase + (remainder > 0 ? 1 : 0);
    if (remainder > 0) remainder--;
    if (nCards <= 0) continue;
    addRandomLeafCardsAroundTip(builder, tips[i], nCards, cardSize, spreadRadius, species, rng);
  }

  return builder.finalize();
}

function generatePalmTree(species: TreeSpeciesParams, seed: number, isLod1: boolean): RawTreeGeometryData {
  const rng = createSeededRng(seed);
  const builder = new TreeMeshBuilder();

  const height = species.trunkHeightM * (0.90 + rng() * 0.24);
  const baseRadius = species.trunkRadiusM * (0.90 + rng() * 0.20);
  const segs = isLod1 ? 5 : 14;
  const sides = isLod1 ? 5 : 7;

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

  // Ringed palm bark modulation on LOD0
  const ringMod = isLod1 ? undefined : (segIdx: number) => (segIdx > 0 && segIdx < segs ? (segIdx % 2 === 0 ? 1.09 : 0.96) : 1.0);
  builder.addTube(points, radii, sides, species.barkColor, 0.58, 0.86, 0.0, 0.38, true, ringMod);

  const crownBase = points[points.length - 1];
  const crownShaftTop: Vec3 = { x: crownBase.x, y: crownBase.y + 0.55, z: crownBase.z };
  builder.addTube(
    [crownBase, crownShaftTop],
    [baseRadius * 0.72, baseRadius * 0.45],
    isLod1 ? 5 : 6,
    [0.24, 0.42, 0.18],
    0.72,
    0.92,
    0.38,
    0.46,
    true
  );

  // Arching segmented palm fronds using slot 3
  const frondUv = getFoliageAtlasUvRect(species.leafSlot);
  const [u0, v0, u1, v1] = frondUv;
  const frondCount = isLod1 ? 8 : 14;
  const frondSegs = isLod1 ? 2 : 4;
  const frondLen = species.leafCardSizeM * (0.94 + rng() * 0.22);
  const frondWidth = isLod1 ? 1.85 : 1.38;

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
    const cr = species.leafColor[0] * shade;
    const cg = species.leafColor[1] * shade;
    const cb = species.leafColor[2] * shade;

    let prevL = -1;
    let prevR = -1;
    for (let s = 0; s <= frondSegs; s++) {
      const t = s / frondSegs;
      const dist = t * fLen;
      const archY = crownShaftTop.y + lift * t - droop * t * t;
      const widthEnv = (0.34 + 0.66 * Math.sin(Math.pow(t, 0.7) * Math.PI * 0.96)) * frondWidth * 0.5;
      const vDrop = widthEnv * 0.22; // Gentle V-fold along leaflets
      const cx = crownShaftTop.x + dirX * dist;
      const cz = crownShaftTop.z + dirZ * dist;
      const ww = 0.44 + t * 0.52;
      const vUv = v0 + (v1 - v0) * t;
      const nx = dirX * 0.2;
      const ny = 0.95;
      const nz = dirZ * 0.2;

      const li = builder.addVertex(
        cx - sideX * widthEnv,
        archY - vDrop,
        cz - sideZ * widthEnv,
        nx,
        ny,
        nz,
        u0,
        vUv,
        cr,
        cg,
        cb,
        ww,
        1.0
      );
      const ri = builder.addVertex(
        cx + sideX * widthEnv,
        archY - vDrop,
        cz + sideZ * widthEnv,
        nx,
        ny,
        nz,
        u1,
        vUv,
        cr,
        cg,
        cb,
        ww,
        1.0
      );
      if (s > 0) {
        builder.addTri(prevL, prevR, li);
        builder.addTri(prevR, ri, li);
      }
      prevL = li;
      prevR = ri;
    }
  }

  return builder.finalize();
}

function generateGuaduaClump(species: TreeSpeciesParams, seed: number, isLod1: boolean): RawTreeGeometryData {
  const rng = createSeededRng(seed);
  const builder = new TreeMeshBuilder();

  const culmCount = isLod1 ? 5 : 8;
  const culmSegs = isLod1 ? 3 : 6;
  const culmSides = isLod1 ? 4 : 5;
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

    const nodeRingMod = isLod1 ? undefined : (segIdx: number) => (segIdx > 0 && segIdx < culmSegs ? 1.12 : 1.0);
    const tint = 0.88 + rng() * 0.22;
    const culmColor: [number, number, number] = [
      species.barkColor[0] * tint,
      species.barkColor[1] * tint,
      species.barkColor[2] * tint,
    ];
    builder.addTube(points, radii, culmSides, culmColor, 0.58, 0.94, 0.0, 0.54, true, nodeRingMod);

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
  const maxCards = isLod1
    ? Math.max(12, Math.floor((species.lod1MaxTris - woodTris) / 2))
    : Math.max(36, Math.floor((species.lod0MaxTris - woodTris) / 2));
  const targetCards = isLod1 ? Math.min(maxCards, 26) : Math.min(maxCards, species.leafDensity);
  const perTip = Math.max(1, Math.floor(targetCards / Math.max(1, leafTips.length)));
  let rem = Math.max(0, targetCards - perTip * leafTips.length);
  const cardSize = isLod1 ? species.leafCardSizeM * 2.25 : species.leafCardSizeM;

  for (const tip of leafTips) {
    const n = perTip + (rem > 0 ? 1 : 0);
    if (rem > 0) rem--;
    addRandomLeafCardsAroundTip(builder, tip, n, cardSize, isLod1 ? 1.15 : 0.85, species, rng);
  }

  return builder.finalize();
}

export function generateTreeModel(modelIndex: number): GeneratedTreeModel {
  const { species, variantIndex, seed } = getTreeModelMeta(modelIndex);
  let lod0: RawTreeGeometryData;
  let lod1: RawTreeGeometryData;

  if (species.kind === 'palm') {
    lod0 = generatePalmTree(species, seed, false);
    lod1 = generatePalmTree(species, seed + 17, true);
  } else if (species.kind === 'guadua') {
    lod0 = generateGuaduaClump(species, seed, false);
    lod1 = generateGuaduaClump(species, seed + 17, true);
  } else {
    lod0 = generateRecursiveTree(species, seed, false);
    lod1 = generateRecursiveTree(species, seed + 17, true);
  }

  return {
    modelIndex,
    speciesId: species.id,
    displayName: species.displayName,
    variantIndex,
    seed,
    lod0,
    lod1,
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
