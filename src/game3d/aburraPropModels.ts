import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { STREET_LAMP_CURB_OFFSET_M } from '../game/streetLamps';
import {
  ABURRA_LAMP_VARIANT_SPECS,
  type AburraLampVariantSpec,
} from '../world/streaming/aburraStreetLamps';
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

function buildConeGeoForSpec(spec: AburraLampVariantSpec, tiltZ: number, topRadius = 0.24): THREE.BufferGeometry {
  const coneHeight = spec.lensHeightM - (spec.armReachM < 0.05 ? 0.16 : 0.1);
  const geo = new THREE.CylinderGeometry(topRadius, spec.coneBottomRadiusM, coneHeight, 10, 1, true);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const fade = new Float32Array(pos.count);
  for (let vi = 0; vi < pos.count; vi++) {
    const vy = pos.getY(vi);
    fade[vi] = Math.max(0, Math.min(1, (vy + coneHeight * 0.5) / coneHeight));
  }
  geo.setAttribute('aConeT', new THREE.BufferAttribute(fade, 1));
  geo.translate(0, -coneHeight * 0.5, 0);
  if (tiltZ !== 0) geo.rotateZ(tiltZ);
  geo.translate(
    spec.armReachM + (spec.armReachM > 0.05 ? 0.04 : 0),
    spec.lensHeightM - (spec.armReachM < 0.05 ? 0.08 : 0.02),
    0
  );
  return geo;
}

function buildPoolGeosForSpec(
  spec: AburraLampVariantSpec,
  curbOffsetM: number
): { sidewalk: THREE.BufferGeometry; flat: THREE.BufferGeometry } {
  const makePoolQuad = (xMin: number, xMax: number, yVal: number): THREE.BufferGeometry => {
    const g = new THREE.PlaneGeometry(xMax - xMin, spec.poolRZ * 2);
    g.rotateX(-Math.PI / 2);
    g.translate((xMin + xMax) * 0.5, yVal, 0);
    const pos = g.attributes.position as THREE.BufferAttribute;
    const uv = g.attributes.uv as THREE.BufferAttribute;
    for (let vi = 0; vi < pos.count; vi++) {
      uv.setXY(
        vi,
        0.5 + (pos.getX(vi) - spec.poolCX) / (spec.poolRX * 2),
        0.5 + pos.getZ(vi) / (spec.poolRZ * 2)
      );
    }
    uv.needsUpdate = true;
    return normalizeForMerge(g);
  };
  const swQuad = makePoolQuad(spec.poolXMin, curbOffsetM - 0.08, 0.022);
  const rdQuad = makePoolQuad(curbOffsetM + 0.04, spec.poolXMax, -SIDEWALK_CURB_HEIGHT_M + 0.032);
  const sidewalk = mergeGeometries([swQuad, rdQuad], false);
  swQuad.dispose();
  rdQuad.dispose();
  const flat = makePoolQuad(spec.poolXMin + 0.2, spec.poolXMax, 0.025);
  return { sidewalk, flat };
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
  // Standard cobra-head (class 2, exact Caldas clásico match)
  lampPoleGeo: THREE.BufferGeometry;
  lampBulbGeo: THREE.BufferGeometry;
  lampConeGeo: THREE.BufferGeometry;
  lampPoolSidewalkGeo: THREE.BufferGeometry;
  lampPoolFlatGeo: THREE.BufferGeometry;
  // Tall avenue/bridge LED luminaire (class 0–1 / main bridges)
  lampAvenuePoleGeo: THREE.BufferGeometry;
  lampAvenueBulbGeo: THREE.BufferGeometry;
  lampAvenueConeGeo: THREE.BufferGeometry;
  lampAvenuePoolSidewalkGeo: THREE.BufferGeometry;
  lampAvenuePoolFlatGeo: THREE.BufferGeometry;
  // Concrete utility pole with crossarm (class 3–4 / steep hillside barrios)
  lampUtilityPoleGeo: THREE.BufferGeometry;
  lampUtilityArmGeo: THREE.BufferGeometry;
  lampUtilityTxGeo: THREE.BufferGeometry;
  lampUtilityBulbGeo: THREE.BufferGeometry;
  lampUtilityConeGeo: THREE.BufferGeometry;
  lampUtilityPoolSidewalkGeo: THREE.BufferGeometry;
  lampUtilityPoolFlatGeo: THREE.BufferGeometry;
  // Short ornamental pedestrian lamp (plazas / parks)
  lampOrnamentalPoleGeo: THREE.BufferGeometry;
  lampOrnamentalBulbGeo: THREE.BufferGeometry;
  lampOrnamentalConeGeo: THREE.BufferGeometry;
  lampOrnamentalPoolGeo: THREE.BufferGeometry;
  sigPostIronGeo: THREE.BufferGeometry;
  sigTrimGeo: THREE.BufferGeometry;
  sigLensGeo: THREE.BufferGeometry;
  dispose: () => void;
}

/**
 * Shared low-poly prop geometries for Valle de Aburrá 1:1.
 * Created once per streaming world and disposed once on world teardown — never per tile.
 */
export function createAburraPropGeometries(): AburraPropGeometries {
  const cobraSpec = ABURRA_LAMP_VARIANT_SPECS.cobra;
  const avenueSpec = ABURRA_LAMP_VARIANT_SPECS.avenue;
  const utilitySpec = ABURRA_LAMP_VARIANT_SPECS.utility;
  const ornamentalSpec = ABURRA_LAMP_VARIANT_SPECS.ornamental;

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

  // 1) Cobra-head street lamp (exact Caldas clásico match)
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
  lHeadBody.translate(cobraSpec.armReachM + 0.04, cobraSpec.lensHeightM + 0.09, 0);
  lampIronParts.push(normalizeForMerge(lHeadBody));
  const lHeadHood = new THREE.BoxGeometry(0.86, 0.08, 0.42);
  lHeadHood.rotateZ(-0.09);
  lHeadHood.translate(cobraSpec.armReachM + 0.04, cobraSpec.lensHeightM + 0.17, 0);
  lampIronParts.push(normalizeForMerge(lHeadHood));
  const lampPoleGeo = mergeGeometries(lampIronParts, false);
  lampIronParts.forEach((g) => g.dispose());

  const lampBulbGeo = new THREE.BoxGeometry(0.58, 0.055, 0.24);
  lampBulbGeo.rotateZ(-0.09);
  lampBulbGeo.translate(cobraSpec.armReachM + 0.04, cobraSpec.lensHeightM + 0.005, 0);

  const lampConeGeo = buildConeGeoForSpec(cobraSpec, 0.11, 0.24);
  const cobraPools = buildPoolGeosForSpec(cobraSpec, STREET_LAMP_CURB_OFFSET_M);
  const lampPoolSidewalkGeo = cobraPools.sidewalk;
  const lampPoolFlatGeo = cobraPools.flat;

  // 2) Tall Avenue / Bridge LED mast (class 0–1 / main bridges)
  const aveParts: THREE.BufferGeometry[] = [];
  const aBase = new THREE.CylinderGeometry(0.28, 0.31, 0.1, 6);
  aBase.translate(0, 0.05, 0);
  aveParts.push(normalizeForMerge(aBase));
  const aPlinth = new THREE.CylinderGeometry(0.18, 0.26, 0.65, 6);
  aPlinth.translate(0, 0.42, 0);
  aveParts.push(normalizeForMerge(aPlinth));
  const aMast = new THREE.CylinderGeometry(0.095, 0.155, 7.25, 6);
  aMast.translate(0, 4.35, 0);
  aveParts.push(normalizeForMerge(aMast));
  const aArm = new THREE.CylinderGeometry(0.06, 0.08, 2.55, 6);
  aArm.rotateZ(-1.26);
  aArm.translate(1.16, 8.32, 0);
  aveParts.push(normalizeForMerge(aArm));
  const aBrace = new THREE.CylinderGeometry(0.036, 0.042, 1.48, 5);
  aBrace.rotateZ(-0.68);
  aBrace.translate(0.56, 7.62, 0);
  aveParts.push(normalizeForMerge(aBrace));
  const aHead = new THREE.BoxGeometry(0.96, 0.13, 0.44);
  aHead.rotateZ(-0.06);
  aHead.translate(avenueSpec.armReachM + 0.04, avenueSpec.lensHeightM + 0.08, 0);
  aveParts.push(normalizeForMerge(aHead));
  const aCap = new THREE.BoxGeometry(1.06, 0.06, 0.5);
  aCap.rotateZ(-0.06);
  aCap.translate(avenueSpec.armReachM + 0.04, avenueSpec.lensHeightM + 0.16, 0);
  aveParts.push(normalizeForMerge(aCap));
  const lampAvenuePoleGeo = mergeGeometries(aveParts, false);
  aveParts.forEach((g) => g.dispose());

  const lampAvenueBulbGeo = new THREE.BoxGeometry(0.76, 0.055, 0.3);
  lampAvenueBulbGeo.rotateZ(-0.06);
  lampAvenueBulbGeo.translate(avenueSpec.armReachM + 0.04, avenueSpec.lensHeightM + 0.005, 0);

  const lampAvenueConeGeo = buildConeGeoForSpec(avenueSpec, 0.1, 0.28);
  const avePools = buildPoolGeosForSpec(avenueSpec, STREET_LAMP_CURB_OFFSET_M);
  const lampAvenuePoolSidewalkGeo = avePools.sidewalk;
  const lampAvenuePoolFlatGeo = avePools.flat;

  // 3) Concrete utility pole + top crossarm + chunky insulators (NO thin wires for crisp 360p!)
  const utilConcreteParts: THREE.BufferGeometry[] = [];
  const uCollar = new THREE.CylinderGeometry(0.18, 0.22, 0.38, 6);
  uCollar.translate(0, 0.19, 0);
  utilConcreteParts.push(normalizeForMerge(uCollar));
  const uShaft = new THREE.CylinderGeometry(0.095, 0.17, 7.25, 6);
  uShaft.translate(0, 3.82, 0);
  utilConcreteParts.push(normalizeForMerge(uShaft));
  const lampUtilityPoleGeo = mergeGeometries(utilConcreteParts, false);
  utilConcreteParts.forEach((g) => g.dispose());

  const utilArmParts: THREE.BufferGeometry[] = [];
  const uCrossarm = new THREE.BoxGeometry(0.12, 0.12, 1.68);
  uCrossarm.translate(0, 7.18, 0);
  utilArmParts.push(normalizeForMerge(uCrossarm));
  // 3 chunky ceramic insulator pins readable at 360p without flickering wires
  for (const iz of [-0.66, 0, 0.66]) {
    const uPin = new THREE.CylinderGeometry(0.055, 0.04, 0.18, 5);
    uPin.translate(0, 7.32, iz);
    utilArmParts.push(normalizeForMerge(uPin));
  }
  const uBracket = new THREE.BoxGeometry(0.14, 0.12, 0.16);
  uBracket.translate(0.12, 6.45, 0);
  utilArmParts.push(normalizeForMerge(uBracket));
  const uArm = new THREE.CylinderGeometry(0.042, 0.052, 1.38, 5);
  uArm.rotateZ(-1.28);
  uArm.translate(0.68, 6.66, 0);
  utilArmParts.push(normalizeForMerge(uArm));
  const uHead = new THREE.BoxGeometry(0.64, 0.14, 0.3);
  uHead.rotateZ(-0.1);
  uHead.translate(utilitySpec.armReachM + 0.04, utilitySpec.lensHeightM + 0.08, 0);
  utilArmParts.push(normalizeForMerge(uHead));
  const lampUtilityArmGeo = mergeGeometries(utilArmParts, false);
  utilArmParts.forEach((g) => g.dispose());

  // Optional cylindrical distribution transformer (~22% deterministic subset of utility poles)
  const txParts: THREE.BufferGeometry[] = [];
  const txDrum = new THREE.CylinderGeometry(0.24, 0.24, 0.72, 7);
  txDrum.translate(-0.36, 5.15, 0);
  txParts.push(normalizeForMerge(txDrum));
  const txStrap = new THREE.BoxGeometry(0.28, 0.14, 0.22);
  txStrap.translate(-0.16, 5.15, 0);
  txParts.push(normalizeForMerge(txStrap));
  const lampUtilityTxGeo = mergeGeometries(txParts, false);
  txParts.forEach((g) => g.dispose());

  const lampUtilityBulbGeo = new THREE.BoxGeometry(0.46, 0.05, 0.22);
  lampUtilityBulbGeo.rotateZ(-0.1);
  lampUtilityBulbGeo.translate(utilitySpec.armReachM + 0.04, utilitySpec.lensHeightM + 0.005, 0);

  const lampUtilityConeGeo = buildConeGeoForSpec(utilitySpec, 0.12, 0.22);
  const utilPools = buildPoolGeosForSpec(utilitySpec, STREET_LAMP_CURB_OFFSET_M);
  const lampUtilityPoolSidewalkGeo = utilPools.sidewalk;
  const lampUtilityPoolFlatGeo = utilPools.flat;

  // 4) Ornamental pedestrian lamp (plazas / parks, heritage cast-iron hexagonal lantern)
  const lensY = ornamentalSpec.lensHeightM;
  const ornParts: THREE.BufferGeometry[] = [];
  // Stepped octagonal base pad
  const oBase = new THREE.CylinderGeometry(0.24, 0.28, 0.14, 8);
  oBase.translate(0, 0.07, 0);
  ornParts.push(normalizeForMerge(oBase));
  // Molded pedestal plinth
  const oPlinth = new THREE.CylinderGeometry(0.155, 0.22, 0.62, 8);
  oPlinth.translate(0, 0.45, 0);
  ornParts.push(normalizeForMerge(oPlinth));
  // Lower decorative collar ring
  const oLowerRing = new THREE.CylinderGeometry(0.195, 0.195, 0.08, 8);
  oLowerRing.translate(0, 0.80, 0);
  ornParts.push(normalizeForMerge(oLowerRing));
  // Tapered cast-iron main shaft (open-ended to keep vertex budget lean)
  const shaftBottom = 0.84;
  const shaftTop = lensY - 0.50;
  const shaftH = shaftTop - shaftBottom;
  const oShaft = new THREE.CylinderGeometry(0.068, 0.108, shaftH, 8, 1, true);
  oShaft.translate(0, shaftBottom + shaftH * 0.5, 0);
  ornParts.push(normalizeForMerge(oShaft));
  // Mid-shaft astragal ring
  const oMidRing = new THREE.CylinderGeometry(0.104, 0.104, 0.075, 8);
  oMidRing.translate(0, shaftBottom + shaftH * 0.44, 0);
  ornParts.push(normalizeForMerge(oMidRing));
  // Flared capital collar beneath lantern head
  const oCollar = new THREE.CylinderGeometry(0.175, 0.082, 0.16, 8);
  oCollar.translate(0, shaftTop + 0.08, 0);
  ornParts.push(normalizeForMerge(oCollar));
  // Hexagonal lantern gallery tray
  const galleryY = shaftTop + 0.21;
  const oGallery = new THREE.CylinderGeometry(0.24, 0.155, 0.10, 6);
  oGallery.translate(0, galleryY, 0);
  ornParts.push(normalizeForMerge(oGallery));
  // 6 slender corner wrought-iron mullions framing the glowing tapered glass diffuser
  const cageBottomY = galleryY + 0.04;
  const cageH = 0.48;
  const cageCenterY = cageBottomY + cageH * 0.5;
  const cageR = 0.205;
  const cageTilt = 0.16;
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3 + Math.PI / 6;
    const strut = new THREE.BoxGeometry(0.024, cageH, 0.024);
    strut.rotateZ(-cageTilt);
    strut.translate(cageR, cageCenterY, 0);
    strut.rotateY(a);
    ornParts.push(normalizeForMerge(strut));
  }
  // Hexagonal overhanging roof eave
  const eaveY = cageBottomY + cageH;
  const oEave = new THREE.CylinderGeometry(0.35, 0.38, 0.055, 6);
  oEave.translate(0, eaveY + 0.025, 0);
  ornParts.push(normalizeForMerge(oEave));
  // Pagoda/bell cupola roof
  const oRoof = new THREE.ConeGeometry(0.36, 0.26, 6);
  oRoof.translate(0, eaveY + 0.18, 0);
  ornParts.push(normalizeForMerge(oRoof));
  // Upper lantern vent crown
  const oCrown = new THREE.CylinderGeometry(0.09, 0.135, 0.09, 6);
  oCrown.translate(0, eaveY + 0.34, 0);
  ornParts.push(normalizeForMerge(oCrown));
  // Classic finial spire
  const oFinial = new THREE.ConeGeometry(0.058, 0.20, 6);
  oFinial.translate(0, eaveY + 0.48, 0);
  ornParts.push(normalizeForMerge(oFinial));
  const lampOrnamentalPoleGeo = mergeGeometries(ornParts, false);
  ornParts.forEach((g) => g.dispose());

  // Tapered hexagonal emissive glass diffuser nested cleanly inside the 6 corner mullions
  const lampOrnamentalBulbGeo = new THREE.CylinderGeometry(0.22, 0.145, 0.44, 6);
  lampOrnamentalBulbGeo.translate(0, cageCenterY, 0);

  const lampOrnamentalConeGeo = buildConeGeoForSpec(ornamentalSpec, 0, 0.22);
  const ornPools = buildPoolGeosForSpec(ornamentalSpec, 0);
  ornPools.sidewalk.dispose();
  const lampOrnamentalPoolGeo = ornPools.flat;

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
    lampAvenuePoleGeo,
    lampAvenueBulbGeo,
    lampAvenueConeGeo,
    lampAvenuePoolSidewalkGeo,
    lampAvenuePoolFlatGeo,
    lampUtilityPoleGeo,
    lampUtilityArmGeo,
    lampUtilityTxGeo,
    lampUtilityBulbGeo,
    lampUtilityConeGeo,
    lampUtilityPoolSidewalkGeo,
    lampUtilityPoolFlatGeo,
    lampOrnamentalPoleGeo,
    lampOrnamentalBulbGeo,
    lampOrnamentalConeGeo,
    lampOrnamentalPoolGeo,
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
      lampAvenuePoleGeo.dispose();
      lampAvenueBulbGeo.dispose();
      lampAvenueConeGeo.dispose();
      lampAvenuePoolSidewalkGeo.dispose();
      lampAvenuePoolFlatGeo.dispose();
      lampUtilityPoleGeo.dispose();
      lampUtilityArmGeo.dispose();
      lampUtilityTxGeo.dispose();
      lampUtilityBulbGeo.dispose();
      lampUtilityConeGeo.dispose();
      lampUtilityPoolSidewalkGeo.dispose();
      lampUtilityPoolFlatGeo.dispose();
      lampOrnamentalPoleGeo.dispose();
      lampOrnamentalBulbGeo.dispose();
      lampOrnamentalConeGeo.dispose();
      lampOrnamentalPoolGeo.dispose();
      sigPostIronGeo.dispose();
      sigTrimGeo.dispose();
      sigLensGeo.dispose();
    },
  };
}
