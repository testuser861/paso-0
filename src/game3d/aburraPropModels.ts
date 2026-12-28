import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  STREET_LAMP_ARM_REACH_M,
  STREET_LAMP_CURB_OFFSET_M,
  STREET_LAMP_LENS_HEIGHT_M,
} from '../game/streetLamps';
import { SIDEWALK_CURB_HEIGHT_M } from '../world/streaming/geometry/common';

function normalizeForMerge(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const nonIndexed = g.index ? g.toNonIndexed() : g;
  if (!nonIndexed.getAttribute('normal')) nonIndexed.computeVertexNormals();
  if (!nonIndexed.getAttribute('uv')) {
    const count = nonIndexed.getAttribute('position').count;
    nonIndexed.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  if (nonIndexed !== g) g.dispose();
  return nonIndexed;
}

function bakeCrownVertexAo(geo: THREE.BufferGeometry): void {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const cols = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const px = pos.getX(i);
    const py = pos.getY(i);
    const pz = pos.getZ(i);
    const radial = Math.min(1, Math.hypot(px, py * 0.85, pz) / 2.65);
    const heightT = THREE.MathUtils.clamp((py + 2.2) / 4.7, 0, 1);
    const ao = THREE.MathUtils.clamp(0.54 + heightT * 0.36 + radial * 0.18, 0.54, 1.06);
    cols[i * 3] = ao;
    cols[i * 3 + 1] = ao;
    cols[i * 3 + 2] = ao * 0.96;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
}

export const ABURRA_LEAF_COLORS: ReadonlyArray<THREE.Color> = [
  new THREE.Color('#2e6b46'),
  new THREE.Color('#3c7d49'),
  new THREE.Color('#355f38'),
  new THREE.Color('#4a854b'),
  new THREE.Color('#5d8d41'),
];

export interface AburraPropGeometries {
  trunkGeo: THREE.BufferGeometry;
  crownHiGeo: THREE.BufferGeometry;
  crownLoGeo: THREE.BufferGeometry;
  lampPoleGeo: THREE.BufferGeometry;
  lampBulbGeo: THREE.BufferGeometry;
  lampConeGeo: THREE.BufferGeometry;
  lampPoolSidewalkGeo: THREE.BufferGeometry;
  lampPoolFlatGeo: THREE.BufferGeometry;
  sigPostIronGeo: THREE.BufferGeometry;
  sigTrimGeo: THREE.BufferGeometry;
  sigLensGeo: THREE.BufferGeometry;
  dispose: () => void;
}

/**
 * Shared prop geometries matching Caldas clásico (`src/game3d/worldProps3d.ts`) verbatim.
 * Created once per streaming world and disposed once on world teardown — never per tile.
 */
export function createAburraPropGeometries(): AburraPropGeometries {
  // Tree trunk
  const trunkGeo = new THREE.CylinderGeometry(0.18, 0.32, 3.8, 7);
  {
    const tPos = trunkGeo.getAttribute('position') as THREE.BufferAttribute;
    const tCols = new Float32Array(tPos.count * 3);
    for (let i = 0; i < tPos.count; i++) {
      const ty = THREE.MathUtils.clamp((tPos.getY(i) + 1.9) / 3.8, 0, 1);
      const ao =
        ty < 0.22
          ? 0.62 + (ty / 0.22) * 0.34
          : ty > 0.7
            ? 0.96 - ((ty - 0.7) / 0.3) * 0.36
            : 0.96;
      tCols[i * 3] = ao;
      tCols[i * 3 + 1] = ao;
      tCols[i * 3 + 2] = ao;
    }
    trunkGeo.setAttribute('color', new THREE.BufferAttribute(tCols, 3));
  }

  // Tree crowns (high LOD for near ring, low LOD for mid ring)
  const crownParts: THREE.BufferGeometry[] = [];
  const cMain = new THREE.DodecahedronGeometry(2.15, 1);
  cMain.translate(0, 0.15, 0);
  crownParts.push(normalizeForMerge(cMain));
  const cSub1 = new THREE.DodecahedronGeometry(1.55, 1);
  cSub1.translate(1.25, -0.25, 0.75);
  crownParts.push(normalizeForMerge(cSub1));
  const cSub2 = new THREE.DodecahedronGeometry(1.45, 1);
  cSub2.translate(-1.15, -0.15, -0.85);
  crownParts.push(normalizeForMerge(cSub2));
  const cTop = new THREE.DodecahedronGeometry(1.35, 1);
  cTop.translate(-0.3, 1.15, 0.4);
  crownParts.push(normalizeForMerge(cTop));
  const crownHiGeo = mergeGeometries(crownParts, false);
  crownParts.forEach((g) => g.dispose());
  const crownLoGeo = new THREE.IcosahedronGeometry(2.35, 0);
  bakeCrownVertexAo(crownHiGeo);
  bakeCrownVertexAo(crownLoGeo);

  // Street lamp pole + downward hooded luminaire housing
  const lampIronParts: THREE.BufferGeometry[] = [];
  const lFlange = new THREE.CylinderGeometry(0.24, 0.25, 0.08, 6);
  lFlange.translate(0, 0.04, 0);
  lampIronParts.push(normalizeForMerge(lFlange));
  const lPlinth = new THREE.CylinderGeometry(0.16, 0.22, 0.46, 6);
  lPlinth.translate(0, 0.27, 0);
  lampIronParts.push(normalizeForMerge(lPlinth));
  const lMast = new THREE.CylinderGeometry(0.085, 0.125, 4.95, 6);
  lMast.translate(0, 2.94, 0);
  lampIronParts.push(normalizeForMerge(lMast));
  const lArmA = new THREE.CylinderGeometry(0.06, 0.075, 0.96, 6);
  lArmA.rotateZ(-0.92);
  lArmA.translate(0.36, 5.56, 0);
  lampIronParts.push(normalizeForMerge(lArmA));
  const lArmB = new THREE.CylinderGeometry(0.052, 0.06, 1.02, 6);
  lArmB.rotateZ(-1.32);
  lArmB.translate(1.16, 5.96, 0);
  lampIronParts.push(normalizeForMerge(lArmB));
  const lBrace = new THREE.CylinderGeometry(0.032, 0.038, 1.06, 5);
  lBrace.rotateZ(-0.62);
  lBrace.translate(0.34, 5.18, 0);
  lampIronParts.push(normalizeForMerge(lBrace));
  const lHeadBody = new THREE.BoxGeometry(0.76, 0.15, 0.34);
  lHeadBody.rotateZ(-0.09);
  lHeadBody.translate(STREET_LAMP_ARM_REACH_M + 0.04, STREET_LAMP_LENS_HEIGHT_M + 0.09, 0);
  lampIronParts.push(normalizeForMerge(lHeadBody));
  const lHeadHood = new THREE.BoxGeometry(0.86, 0.08, 0.42);
  lHeadHood.rotateZ(-0.09);
  lHeadHood.translate(STREET_LAMP_ARM_REACH_M + 0.04, STREET_LAMP_LENS_HEIGHT_M + 0.17, 0);
  lampIronParts.push(normalizeForMerge(lHeadHood));
  const lampPoleGeo = mergeGeometries(lampIronParts, false);
  lampIronParts.forEach((g) => g.dispose());

  const lampBulbGeo = new THREE.BoxGeometry(0.58, 0.055, 0.24);
  lampBulbGeo.rotateZ(-0.09);
  lampBulbGeo.translate(STREET_LAMP_ARM_REACH_M + 0.04, STREET_LAMP_LENS_HEIGHT_M + 0.005, 0);

  // Subtle downward volumetric glow cone matching Caldas clásico (worldProps3d.ts)
  const coneHeight = STREET_LAMP_LENS_HEIGHT_M - 0.1;
  const lampConeGeo = new THREE.CylinderGeometry(0.24, 2.75, coneHeight, 12, 1, true);
  const conePos = lampConeGeo.attributes.position as THREE.BufferAttribute;
  const coneFade = new Float32Array(conePos.count);
  for (let vi = 0; vi < conePos.count; vi++) {
    const vy = conePos.getY(vi);
    coneFade[vi] = Math.max(0, Math.min(1, (vy + coneHeight * 0.5) / coneHeight));
  }
  lampConeGeo.setAttribute('aConeT', new THREE.BufferAttribute(coneFade, 1));
  lampConeGeo.translate(0, -coneHeight * 0.5, 0);
  lampConeGeo.rotateZ(0.11);
  lampConeGeo.translate(STREET_LAMP_ARM_REACH_M + 0.04, STREET_LAMP_LENS_HEIGHT_M - 0.02, 0);

  // Ground light pool geometries sharing one continuous elliptical UV space centered over the lane
  const poolCX = 2.15;
  const poolRX = 5.65;
  const poolRZ = 8.8;
  const makePoolQuad = (xMin: number, xMax: number, yVal: number): THREE.BufferGeometry => {
    const g = new THREE.PlaneGeometry(xMax - xMin, poolRZ * 2);
    g.rotateX(-Math.PI / 2);
    g.translate((xMin + xMax) * 0.5, yVal, 0);
    const pos = g.attributes.position as THREE.BufferAttribute;
    const uv = g.attributes.uv as THREE.BufferAttribute;
    for (let vi = 0; vi < pos.count; vi++) {
      uv.setXY(vi, 0.5 + (pos.getX(vi) - poolCX) / (poolRX * 2), 0.5 + pos.getZ(vi) / (poolRZ * 2));
    }
    uv.needsUpdate = true;
    return normalizeForMerge(g);
  };
  // Relative to sidewalk pole base (y = roadY + SIDEWALK_CURB_HEIGHT_M)
  const swQuad = makePoolQuad(-2.0, STREET_LAMP_CURB_OFFSET_M - 0.08, 0.022);
  const rdQuad = makePoolQuad(STREET_LAMP_CURB_OFFSET_M + 0.04, 7.8, -SIDEWALK_CURB_HEIGHT_M + 0.032);
  const lampPoolSidewalkGeo = mergeGeometries([swQuad, rdQuad], false);
  swQuad.dispose();
  rdQuad.dispose();
  // Relative to highway/bridge/service pole base (y = roadY + 0.02..0.04)
  const lampPoolFlatGeo = makePoolQuad(-1.8, 7.8, 0.025);

  // Traffic signal pole + cantilever arm + housing + yellow trim + lenses
  const sigIronParts: THREE.BufferGeometry[] = [];
  const sPost = new THREE.CylinderGeometry(0.11, 0.15, 5.4, 8);
  sPost.translate(0, 2.7, 0);
  sigIronParts.push(normalizeForMerge(sPost));
  const sArm = new THREE.BoxGeometry(3.2, 0.14, 0.14);
  sArm.translate(-1.55, 5.25, 0);
  sigIronParts.push(normalizeForMerge(sArm));
  const sHousing = new THREE.BoxGeometry(0.46, 1.32, 0.34);
  sHousing.translate(-2.65, 4.82, 0);
  sigIronParts.push(normalizeForMerge(sHousing));
  const sigPostIronGeo = mergeGeometries(sigIronParts, false);
  sigIronParts.forEach((g) => g.dispose());

  const sigTrimGeo = new THREE.BoxGeometry(0.52, 1.38, 0.06);
  sigTrimGeo.translate(-2.65, 4.82, -0.15);
  const sigLensGeo = new THREE.SphereGeometry(0.135, 8, 8);

  return {
    trunkGeo,
    crownHiGeo,
    crownLoGeo,
    lampPoleGeo,
    lampBulbGeo,
    lampConeGeo,
    lampPoolSidewalkGeo,
    lampPoolFlatGeo,
    sigPostIronGeo,
    sigTrimGeo,
    sigLensGeo,
    dispose() {
      trunkGeo.dispose();
      crownHiGeo.dispose();
      crownLoGeo.dispose();
      lampPoleGeo.dispose();
      lampBulbGeo.dispose();
      lampConeGeo.dispose();
      lampPoolSidewalkGeo.dispose();
      lampPoolFlatGeo.dispose();
      sigPostIronGeo.dispose();
      sigTrimGeo.dispose();
      sigLensGeo.dispose();
    },
  };
}
