import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  buildRemodeledCharacterParts,
  buildRemodeledDriverSilhouette,
  buildRemodeledPoliceMotoRiderSilhouette,
  getSharedCharacterHairMat,
} from './characterModel3d';
import {
  computeDamagedMirrorGloss,
  getSharedCarBodyMirrorUniforms,
  getVehicleMirrorGloss,
} from './carBodyMirror3d';
import { isMotoKind, isPoliceKind, type ClimbState, type EuphoriaBodyState, type RagdollState, type Vehicle, type VehicleKind } from '../game/types';
import {
  applyClimbDynamicsToPose,
  computeCharacterClimbPoseInPlace,
  type ClimbDynamicsState,
} from '../game/climb';
import { ENTITY_SCALE } from '../game/entityScale';
import { BINOCULARS_HIDE_PROP_PROGRESS } from '../game/weapons';
import type { PoliceArrestMode, PoliceArrestPhase } from '../game/policeArrest';
import { solveMotoPickupPose, type MotoPickupKind, type MotoPickupSide } from '../game/motoPickupIK';
import {
  computeRagdollTorsoFrameInPlace,
  RN_ELBOW_L,
  RN_ELBOW_R,
  RN_FOOT_L,
  RN_FOOT_R,
  RN_HAND_L,
  RN_HAND_R,
  RN_HEAD,
  RN_KNEE_L,
  RN_KNEE_R,
  RN_PELVIS,
  RN_SHOULDER_L,
  RN_SHOULDER_R,
} from '../game/ragdollPhysics';
import {
  getVehicleChassisSpec,
} from '../game/vehicleSuspension';
import {
  computeCharacterLocomotionPoseInPlace,
  createCharacterRunPoseScratch,
  type CharacterLocomotionHint,
} from '../game/characterRunPose';
import {
  applyDirectionalAimLegsToPose,
  applyLocomotionDynamicsToPose,
  type LocomotionDynamicsState,
} from '../game/locomotionDynamics';
import {
  computeFootArrestPoseInPlace,
  computeVehicleArrestPoseInPlace,
  createCharacterArrestPoseScratch,
  createTwoBoneArmIkScratch,
  RIG_LOWER_ARM_LEN,
  RIG_SHOULDER_LOCAL_Y,
  RIG_SHOULDER_LOCAL_Z,
  RIG_UPPER_ARM_LEN,
  solveTwoBoneArmIkInPlace,
} from '../game/characterArrestPose';
import {
  applyJumpDynamicsToPose,
  computeCharacterJumpPoseInPlace,
  type CharacterJumpPoseInput,
  type JumpDynamicsState,
} from '../game/characterJumpPose';
import { clamp01 } from '../game/mathUtils';

const _runPoseScratch = createCharacterRunPoseScratch();
const _jumpPoseScratch = createCharacterRunPoseScratch();

export interface VehicleRig {
  kind: VehicleKind;
  root: THREE.Group;
  chassisPivot: THREE.Group;
  wheelsGroup: THREE.Group;
  wheelHubs: THREE.Group[];
  motoForkPivot: THREE.Group | null;
  lod0Group: THREE.Group;
  lod1Group: THREE.Group;
  lod2Mesh: THREE.Mesh;
  shadowMesh: THREE.Mesh;
  shadowCasts: THREE.Object3D[];
  driverSeatAnchor: THREE.Group;
  driverDoorPivot: THREE.Group | null;
  rightDoorPivot: THREE.Group | null;
  passengerSeatAnchor: THREE.Group | null;
  npcDriverSilhouette: THREE.Group;
  npcPassengerSilhouette: THREE.Group | null;
  steeringWheel: THREE.Object3D | null;
  hoodPivot: THREE.Group | null;
  trunkPivot: THREE.Group | null;
  hoodIntactMesh: THREE.Mesh | null;
  hoodDamagedMesh: THREE.Mesh | null;
  trunkIntactMesh: THREE.Mesh | null;
  trunkDamagedMesh: THREE.Mesh | null;
  leftDoorIntactMesh: THREE.Mesh | null;
  leftDoorDamagedMesh: THREE.Mesh | null;
  leftDoorTrimIntactMesh: THREE.Mesh | null;
  leftDoorTrimDamagedMesh: THREE.Mesh | null;
  leftDoorBandIntactMesh: THREE.Mesh | null;
  leftDoorBandDamagedMesh: THREE.Mesh | null;
  rightDoorIntactMesh: THREE.Mesh | null;
  rightDoorDamagedMesh: THREE.Mesh | null;
  rightDoorTrimIntactMesh: THREE.Mesh | null;
  rightDoorTrimDamagedMesh: THREE.Mesh | null;
  rightDoorBandIntactMesh: THREE.Mesh | null;
  rightDoorBandDamagedMesh: THREE.Mesh | null;
  leftDoorDecalIntactMesh: THREE.Mesh | null;
  leftDoorDecalDamagedMesh: THREE.Mesh | null;
  rightDoorDecalIntactMesh: THREE.Mesh | null;
  rightDoorDecalDamagedMesh: THREE.Mesh | null;
  wheels: THREE.Object3D[];
  frontSteerPivots: THREE.Group[];
  wheelRadius: number;
  bodyMat: THREE.MeshStandardMaterial;
  glassMat: THREE.MeshStandardMaterial;
  frontGlassMesh: THREE.Mesh | null;
  rearGlassMesh: THREE.Mesh | null;
  rightGlassMesh: THREE.Mesh | null;
  leftQuarterGlassMesh: THREE.Mesh | null;
  doorGlassMesh: THREE.Mesh | null;
  brokenFrontGlassMesh: THREE.Mesh | null;
  brokenRearGlassMesh: THREE.Mesh | null;
  brokenRightGlassMesh: THREE.Mesh | null;
  brokenLeftQuarterGlassMesh: THREE.Mesh | null;
  brokenDoorGlassMesh: THREE.Mesh | null;
  lastBrokenWindowMask: number;
  headlightLenses: THREE.MeshStandardMaterial;
  taillightMat: THREE.MeshStandardMaterial;
  sirenRedMat: THREE.MeshStandardMaterial | null;
  sirenBlueMat: THREE.MeshStandardMaterial | null;
  accentMeshes: THREE.Mesh[];
  baseColor: THREE.Color;
  lastDamageKey: number;
  lastEmissiveState: number;
  lastTaillightState: number;
  lastSirenState: number;
  tailSmoothIntensity: number;
  stoppedNpcHold: number;
  lastLightsActive: boolean;
  lastLod: 0 | 1 | 2;
  lastCastShadow: boolean;
}

export interface CharacterRig {
  isPolice: boolean;
  root: THREE.Group;
  bodyPivot: THREE.Group;
  headPivot: THREE.Group;
  lod1Group: THREE.Group;
  shadowCasts: THREE.Object3D[];
  legL: THREE.Group;
  legR: THREE.Group;
  kneeL: THREE.Group;
  kneeR: THREE.Group;
  ankleL?: THREE.Group;
  ankleR?: THREE.Group;
  armL: THREE.Group;
  armR: THREE.Group;
  elbowL: THREE.Group;
  elbowR: THREE.Group;
  hairMesh: THREE.Mesh | null;
  shirtMat: THREE.MeshStandardMaterial;
  lastEmissiveActive: boolean;
  lastLod: 0 | 1;
  lastCastShadow: boolean;
  pistolGroup: THREE.Group | null;
  muzzleFlashMesh: THREE.Mesh | null;
  molotovGroup: THREE.Group | null;
  molotovFlameMesh: THREE.Mesh | null;
  grenadeGroup: THREE.Group | null;
  binocularsGroup: THREE.Group | null;
  handcuffsGroup: THREE.Group | null;
  policeCapGroup: THREE.Group | null;
  policeHelmetGroup: THREE.Group | null;
}

interface MergedCarTemplate {
  bodyGeo: THREE.BufferGeometry;
  darkTrimGeo: THREE.BufferGeometry;
  chromeGeo: THREE.BufferGeometry;
  interiorGeo: THREE.BufferGeometry;
  seatGeo: THREE.BufferGeometry;
  frontGlassGeo: THREE.BufferGeometry;
  rearGlassGeo: THREE.BufferGeometry;
  rightGlassGeo: THREE.BufferGeometry;
  leftQuarterGlassGeo: THREE.BufferGeometry | null;
  brokenFrontGlassGeo: THREE.BufferGeometry;
  brokenRearGlassGeo: THREE.BufferGeometry;
  brokenRightGlassGeo: THREE.BufferGeometry;
  brokenLeftQuarterGlassGeo: THREE.BufferGeometry | null;
  headlightGeo: THREE.BufferGeometry;
  taillightGeo: THREE.BufferGeometry;
  doorBodyGeo: THREE.BufferGeometry;
  doorBodyDamagedGeo: THREE.BufferGeometry;
  doorTrimGeo: THREE.BufferGeometry;
  doorTrimDamagedGeo: THREE.BufferGeometry;
  doorGlassGeo: THREE.BufferGeometry;
  brokenDoorGlassGeo: THREE.BufferGeometry;
  doorBandGeo: THREE.BufferGeometry | null;
  doorBandDamagedGeo: THREE.BufferGeometry | null;
  doorHingePos: [number, number, number];
  rightDoorBodyGeo: THREE.BufferGeometry;
  rightDoorBodyDamagedGeo: THREE.BufferGeometry;
  rightDoorTrimGeo: THREE.BufferGeometry;
  rightDoorTrimDamagedGeo: THREE.BufferGeometry;
  rightDoorBandGeo: THREE.BufferGeometry | null;
  rightDoorBandDamagedGeo: THREE.BufferGeometry | null;
  rightDoorPos: [number, number, number];
  hoodPos: [number, number, number];
  hoodGeo: THREE.BufferGeometry;
  hoodDamagedGeo: THREE.BufferGeometry;
  trunkPos: [number, number, number];
  trunkGeo: THREE.BufferGeometry;
  trunkDamagedGeo: THREE.BufferGeometry;
  trunkTrimGeo: THREE.BufferGeometry | null;
  trunkPlateGeo: THREE.BufferGeometry | null;
  rearGlassOnTrunk: boolean;
  extraTireGeo: THREE.BufferGeometry | null;
  extraSignGeo: THREE.BufferGeometry | null;
  extraBandGeo: THREE.BufferGeometry | null;
  plateGeo: THREE.BufferGeometry | null;
  yellowPlateGeo: THREE.BufferGeometry | null;
  policeLimeGeo: THREE.BufferGeometry | null;
  policeNavyGeo: THREE.BufferGeometry | null;
  policeUnitDecalGeo: THREE.BufferGeometry | null;
  policeTailgateDecalGeo: THREE.BufferGeometry | null;
  policeDoorDecalLeftGeo: THREE.BufferGeometry | null;
  policeDoorDecalLeftDamagedGeo: THREE.BufferGeometry | null;
  policeDoorDecalRightGeo: THREE.BufferGeometry | null;
  policeDoorDecalRightDamagedGeo: THREE.BufferGeometry | null;
  busSideRightGeo: THREE.BufferGeometry | null;
  busSideLeftGeo: THREE.BufferGeometry | null;
  busFrontBannerGeo: THREE.BufferGeometry | null;
  busFrontNoseGeo: THREE.BufferGeometry | null;
  busRearDecalGeo: THREE.BufferGeometry | null;
  busAmberLightGeo: THREE.BufferGeometry | null;
  busReverseLightGeo: THREE.BufferGeometry | null;
  busRedAccentGeo: THREE.BufferGeometry | null;
  busPlateGeo: THREE.BufferGeometry | null;
  wolverineRearBadgeGeo: THREE.BufferGeometry | null;
  wolverinePlateGeo: THREE.BufferGeometry | null;
  memeoRearBadgeGeo: THREE.BufferGeometry | null;
  memeoPlateGeo: THREE.BufferGeometry | null;
  memeoBowtieGeo: THREE.BufferGeometry | null;
  salantoRearBadgeGeo: THREE.BufferGeometry | null;
  salantoFrontEmblemGeo: THREE.BufferGeometry | null;
  salantoPlateGeo: THREE.BufferGeometry | null;
  sirenRedGeo: THREE.BufferGeometry | null;
  sirenBlueGeo: THREE.BufferGeometry | null;
  driverSeatPos: [number, number, number];
  steeringWheelPos: [number, number, number];
  axleX: number;
  trackZ: number;
  wheelRadius: number;
}

interface MergedMotoTemplate {
  bodyGeo: THREE.BufferGeometry;
  darkTrimGeo: THREE.BufferGeometry;
  chromeGeo: THREE.BufferGeometry;
  seatGeo: THREE.BufferGeometry;
  taillightGeo: THREE.BufferGeometry;
  forkBodyGeo: THREE.BufferGeometry;
  forkChromeGeo: THREE.BufferGeometry;
  forkHeadlightGeo: THREE.BufferGeometry;
}

interface SharedAssets {
  shadowTex: THREE.CanvasTexture;
  shadowGeo: THREE.PlaneGeometry;
  shadowMat: THREE.MeshBasicMaterial;
  tireGeo: THREE.CylinderGeometry;
  rimGeo: THREE.BufferGeometry;
  motoTireGeo: THREE.CylinderGeometry;
  motoRimGeo: THREE.BufferGeometry;
  swRimGeo: THREE.TorusGeometry;
  swSpokeGeo: THREE.BoxGeometry;
  strutGeo: THREE.CylinderGeometry;
  tireMat: THREE.MeshStandardMaterial;
  rimMat: THREE.MeshStandardMaterial;
  chromeMat: THREE.MeshStandardMaterial;
  darkTrimMat: THREE.MeshStandardMaterial;
  interiorMat: THREE.MeshStandardMaterial;
  seatMat: THREE.MeshStandardMaterial;
  brokenGlassMat: THREE.MeshStandardMaterial;
  taillightMat: THREE.MeshStandardMaterial;
  taxiSignMat: THREE.MeshStandardMaterial;
  plateMat: THREE.MeshStandardMaterial;
  yellowPlateMat: THREE.MeshStandardMaterial;
  policeCheckerMat: THREE.MeshStandardMaterial;
  policeDoorDecalMat: THREE.MeshStandardMaterial;
  policeTailgateMat: THREE.MeshStandardMaterial;
  policeUnitDecalMat: THREE.MeshStandardMaterial;
  policeLimeMat: THREE.MeshStandardMaterial;
  policeNavyMat: THREE.MeshStandardMaterial;
  policeMotoShroudMat: THREE.MeshStandardMaterial;
  policeMotoCheckerPanelMat: THREE.MeshStandardMaterial;
  policeMotoTopBoxBandMat: THREE.MeshStandardMaterial;
  policeMotoUnitMat: THREE.MeshStandardMaterial;
  busSideRightMat: THREE.MeshStandardMaterial;
  busSideLeftMat: THREE.MeshStandardMaterial;
  busFrontBannerMat: THREE.MeshStandardMaterial;
  busFrontNoseMat: THREE.MeshStandardMaterial;
  busRearDecalMat: THREE.MeshStandardMaterial;
  busAmberLightMat: THREE.MeshStandardMaterial;
  busReverseLightMat: THREE.MeshStandardMaterial;
  busRedAccentMat: THREE.MeshStandardMaterial;
  busPlateMat: THREE.MeshStandardMaterial;
  wolverineRearBadgeMat: THREE.MeshStandardMaterial;
  wolverinePlateMat: THREE.MeshStandardMaterial;
  memeoRearBadgeMat: THREE.MeshStandardMaterial;
  memeoPlateMat: THREE.MeshStandardMaterial;
  memeoGoldMat: THREE.MeshStandardMaterial;
  salantoRearBadgeMat: THREE.MeshStandardMaterial;
  salantoFrontEmblemMat: THREE.MeshStandardMaterial;
  salantoPlateMat: THREE.MeshStandardMaterial;
  accentMats: Map<string, THREE.MeshStandardMaterial>;
  motoTemplate: MergedMotoTemplate;
  carTemplates: Map<string, MergedCarTemplate>;
  carLod1Bodies: Map<string, THREE.BufferGeometry>;
  carLod1Trims: Map<string, THREE.BufferGeometry>;
  carLod2Boxes: Map<string, THREE.BufferGeometry>;
  motoLod1Body: THREE.BufferGeometry;
  motoLod1Trim: THREE.BufferGeometry;
  motoLod2Box: THREE.BufferGeometry;
  pistolMetalGeo: THREE.BufferGeometry;
  pistolGripGeo: THREE.BoxGeometry;
  pistolFlashGeo: THREE.OctahedronGeometry;
  pistolGunMat: THREE.MeshStandardMaterial;
  pistolGripMat: THREE.MeshStandardMaterial;
  pistolFlashMat: THREE.MeshBasicMaterial;
  molotovBodyGeo: THREE.BufferGeometry;
  molotovClothGeo: THREE.BoxGeometry;
  molotovFlameGeo: THREE.ConeGeometry;
  molotovGlassMat: THREE.MeshStandardMaterial;
  molotovClothMat: THREE.MeshBasicMaterial;
  molotovFlameMat: THREE.MeshBasicMaterial;
  grenadeBodyGeo: THREE.BufferGeometry;
  grenadeFuseGeo: THREE.BufferGeometry;
  grenadeOliveMat: THREE.MeshStandardMaterial;
  grenadeMetalMat: THREE.MeshStandardMaterial;
}

let cachedAssets: SharedAssets | null = null;

function makeExtrudedProfileBand(
  pts: Array<[number, number]>,
  zMin: number,
  zMax: number,
  bevelSize = 0.06
): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) {
    shape.lineTo(pts[i][0], pts[i][1]);
  }
  shape.closePath();

  const span = Math.max(0.08, zMax - zMin);
  const effBevel = Math.min(bevelSize, span * 0.35);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.02, span - effBevel * 2),
    bevelEnabled: true,
    bevelThickness: effBevel,
    bevelSize: effBevel,
    bevelSegments: 2,
    curveSegments: 4,
  });
  geo.translate(0, 0, zMin + effBevel);
  return geo;
}

/**
 * Normalizes and merges an array of positioned BufferGeometries into a single draw-call geometry.
 */
function mergeNormalized(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const ready: THREE.BufferGeometry[] = [];
  for (const raw of geos) {
    const g = raw.index ? raw.toNonIndexed() : raw.clone();
    if (!g.getAttribute('normal')) {
      g.computeVertexNormals();
    }
    if (!g.getAttribute('uv')) {
      const count = g.getAttribute('position').count;
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
    }
    // Strip any mismatched extra attributes so mergeGeometries never fails
    for (const key of Object.keys(g.attributes)) {
      if (key !== 'position' && key !== 'normal' && key !== 'uv') {
        g.deleteAttribute(key);
      }
    }
    ready.push(g);
    raw.dispose();
  }
  const merged = mergeGeometries(ready, false);
  for (const g of ready) g.dispose();
  return merged;
}

const _tmpMat4 = new THREE.Matrix4();
const _tmpPos = new THREE.Vector3();
const _tmpQuat = new THREE.Quaternion();
const _tmpEuler = new THREE.Euler();
const _tmpScale = new THREE.Vector3(1, 1, 1);

function freezeStaticObject(obj: THREE.Object3D): void {
  obj.updateMatrix();
  obj.matrixAutoUpdate = false;
}

/**
 * Generates crisp jagged perimeter shard teeth around a polygon window opening
 * so shot-out windows leave authentic broken glass splinters along the seal.
 */
function makeBrokenWindowRimGeo(
  corners: Array<[number, number, number]>,
  teethPerEdge = 3,
  insetScale = 0.2
): THREE.BufferGeometry {
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (let i = 0; i < corners.length; i++) {
    cx += corners[i][0];
    cy += corners[i][1];
    cz += corners[i][2];
  }
  const invN = 1 / Math.max(1, corners.length);
  cx *= invN;
  cy *= invN;
  cz *= invN;

  const positions: number[] = [];
  for (let i = 0; i < corners.length; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % corners.length];
    for (let t = 0; t < teethPerEdge; t++) {
      const u0 = t / teethPerEdge;
      const u1 = (t + 1) / teethPerEdge;
      const um = (u0 + u1) * 0.5 + (t % 2 === 0 ? 0.05 : -0.05);
      const ax = a[0] + (b[0] - a[0]) * u0;
      const ay = a[1] + (b[1] - a[1]) * u0;
      const az = a[2] + (b[2] - a[2]) * u0;

      const bx = a[0] + (b[0] - a[0]) * u1;
      const by = a[1] + (b[1] - a[1]) * u1;
      const bz = a[2] + (b[2] - a[2]) * u1;

      const mx = a[0] + (b[0] - a[0]) * um;
      const my = a[1] + (b[1] - a[1]) * um;
      const mz = a[2] + (b[2] - a[2]) * um;

      const toothDepth = insetScale * (t % 2 === 0 ? 1.15 : 0.72);
      const tx = mx + (cx - mx) * toothDepth;
      const ty = my + (cy - my) * toothDepth;
      const tz = mz + (cz - mz) * toothDepth;

      positions.push(ax, ay, az, bx, by, bz, tx, ty, tz);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  const count = positions.length / 3;
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  return geo;
}

function placed(
  geo: THREE.BufferGeometry,
  px: number,
  py: number,
  pz: number,
  rx = 0,
  ry = 0,
  rz = 0,
  order: THREE.EulerOrder = 'XYZ',
  sx = 1,
  sy = 1,
  sz = 1
): THREE.BufferGeometry {
  _tmpPos.set(px, py, pz);
  _tmpEuler.set(rx, ry, rz, order);
  _tmpQuat.setFromEuler(_tmpEuler);
  _tmpScale.set(sx, sy, sz);
  _tmpMat4.compose(_tmpPos, _tmpQuat, _tmpScale);
  geo.applyMatrix4(_tmpMat4);
  return geo;
}

function buildMotoTemplate(): MergedMotoTemplate {
  const bodyParts = [
    placed(new THREE.BoxGeometry(0.64, 0.28, 0.38), 0.26, 0.8, 0, 0, 0, -0.14),
    placed(new THREE.BoxGeometry(0.55, 0.12, 0.22), -0.76, 0.68, 0, 0, 0, 0.18),
  ];

  const darkTrimParts = [placed(new THREE.BoxGeometry(1.36, 0.34, 0.28), 0, 0.5, 0)];

  const chromeParts = [
    placed(new THREE.BoxGeometry(0.45, 0.28, 0.34), 0.05, 0.42, 0),
    placed(new THREE.CylinderGeometry(0.025, 0.025, 0.62, 6), -0.14, 0.34, 0, Math.PI / 2, 0, 0),
    placed(new THREE.CylinderGeometry(0.055, 0.068, 0.94, 8), -0.46, 0.34, 0.2, 0, 0, Math.PI / 2),
  ];

  const seatGeo = placed(new THREE.BoxGeometry(0.72, 0.14, 0.3), -0.34, 0.73, 0, 0, 0, 0.08);
  const taillightGeo = placed(new THREE.BoxGeometry(0.08, 0.09, 0.14), -1.02, 0.72, 0);

  const forkBodyParts = [
    placed(new THREE.BoxGeometry(0.42, 0.08, 0.18), 0.02, 0.34, 0),
    placed(new THREE.BoxGeometry(0.24, 0.26, 0.3), -0.04, 0.56, 0, 0, 0, -0.25),
  ];

  const forkChromeParts = [
    placed(new THREE.CylinderGeometry(0.032, 0.032, 0.76, 8), -0.09, 0.36, -0.11, 0, 0, 0.32),
    placed(new THREE.CylinderGeometry(0.032, 0.032, 0.76, 8), -0.09, 0.36, 0.11, 0, 0, 0.32),
    placed(new THREE.CylinderGeometry(0.026, 0.026, 0.78, 8), -0.28, 0.72, 0, Math.PI / 2, 0, 0),
  ];

  const forkHeadlightGeo = placed(new THREE.SphereGeometry(0.11, 10, 8), 0.08, 0.54, 0);

  return {
    bodyGeo: mergeNormalized(bodyParts),
    darkTrimGeo: mergeNormalized(darkTrimParts),
    chromeGeo: mergeNormalized(chromeParts),
    seatGeo: mergeNormalized([seatGeo]),
    taillightGeo: mergeNormalized([taillightGeo]),
    forkBodyGeo: mergeNormalized(forkBodyParts),
    forkChromeGeo: mergeNormalized(forkChromeParts),
    forkHeadlightGeo: mergeNormalized([forkHeadlightGeo]),
  };
}

function makeDeformedBoxGeo(
  len: number,
  height: number,
  thick: number,
  segX: number,
  segY: number,
  segZ: number,
  offsetX: number,
  offsetY: number,
  offsetZ: number,
  deformVertex: (x: number, y: number, z: number, out: [number, number, number]) => void
): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(len, height, thick, segX, segY, segZ);
  geo.translate(offsetX, offsetY, offsetZ);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const out: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < pos.count; i++) {
    deformVertex(pos.getX(i), pos.getY(i), pos.getZ(i), out);
    pos.setXYZ(i, out[0], out[1], out[2]);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

function buildCarTemplate(
  kind: VehicleKind,
  lengthM: number,
  widthM: number,
  tireGeo: THREE.CylinderGeometry
): MergedCarTemplate {
  const spec = getVehicleChassisSpec(kind);
  const isBus = kind === 'bus';
  const isLargeBus = isBus;
  const isSuv = kind === 'suv';
  const isPolice = kind === 'police';
  const isZapatico = kind === 'zapatico';
  const isWolverine = kind === 'wolverine';
  const isMemeo = kind === 'memeo';
  const isSalanto = kind === 'salanto';
  const wheelRadius = spec.wheelRadius;
  const frontAxleX = spec.wheels[0].x;
  const rearAxleX = spec.wheels[spec.wheels.length - 1].x;
  const trackZ = Math.abs(spec.wheels[0].z);

  const hullWidth = isBus ? 2.28 : isSuv ? 1.94 : isPolice ? 1.92 : isZapatico ? 1.54 : isSalanto ? 1.56 : isMemeo ? 1.70 : isWolverine ? 1.74 : 1.78;
  const halfHull = hullWidth * 0.5;
  const bevel = isBus ? 0.075 : isSuv || isPolice ? 0.06 : 0.055;
  const botY = isBus ? 0.38 : isSuv || isPolice ? 0.36 : isZapatico ? 0.27 : isSalanto ? 0.26 : isMemeo ? 0.28 : isWolverine ? 0.30 : 0.28;
  const sillY = isBus ? 0.50 : isSuv ? 0.50 : isPolice ? 0.52 : isZapatico ? 0.40 : isSalanto ? 0.39 : isMemeo ? 0.41 : isWolverine ? 0.43 : 0.42;
  const beltY = isLargeBus ? 1.44 : isPolice ? 1.14 : isSuv ? 1.12 : isWolverine ? 0.99 : isSalanto ? 0.94 : 0.96;
  const roofY = isBus ? 2.66 : isSuv ? 1.86 : isPolice ? 1.84 : isZapatico ? 1.68 : isSalanto ? 1.51 : isMemeo ? 1.51 : isWolverine ? 1.54 : 1.64;
  const cabBackX = isBus ? -3.76 : isSuv ? -2.02 : isPolice ? -0.88 : isZapatico ? -1.60 : isSalanto ? -1.60 : isMemeo ? -1.36 : isWolverine ? -1.34 : -1.26;
  const cabFrontX = isBus ? 3.74 : isSuv ? 1.14 : isPolice ? 1.16 : isZapatico ? 0.94 : isSalanto ? 0.92 : isMemeo ? 0.92 : isWolverine ? 0.96 : 1.06;
  const roofBackX = isBus ? -3.70 : isSuv ? -1.84 : isPolice ? -0.78 : isZapatico ? -1.42 : isSalanto ? -1.32 : isMemeo ? -0.84 : isWolverine ? -0.90 : -0.84;
  const roofFrontX = isBus ? 3.36 : isSuv ? 0.64 : isPolice ? 0.68 : isZapatico ? 0.32 : isSalanto ? 0.22 : isMemeo ? 0.34 : isWolverine ? 0.42 : 0.5;
  const cabW = isBus ? 2.22 : isSuv ? 1.76 : isPolice ? 1.74 : isZapatico ? 1.44 : isSalanto ? 1.42 : isMemeo ? 1.50 : isWolverine ? 1.54 : 1.62;
  const halfCabW = cabW * 0.5;

  const doorRearX = isBus ? 2.02 : isSuv ? -0.26 : isPolice ? -0.10 : isZapatico ? -0.28 : isSalanto ? -0.26 : isMemeo ? -0.22 : isWolverine ? -0.22 : -0.24;
  const doorFrontX = isBus ? 3.32 : isSuv ? 0.80 : isPolice ? 0.86 : isZapatico ? 0.66 : isSalanto ? 0.64 : isMemeo ? 0.68 : isWolverine ? 0.70 : 0.74;
  const doorLen = doorFrontX - doorRearX;
  const doorThick = isZapatico || isSalanto ? 0.10 : 0.11;
  const doorHingeZ = -(halfHull - doorThick * 0.5);
  const doorHingePos: [number, number, number] = [doorFrontX, 0, doorHingeZ];
  const rightDoorPos: [number, number, number] = [doorFrontX, 0, -doorHingeZ];

  const archHalfW = wheelRadius + 0.11;
  const archTopY = Math.min(beltY - 0.10, wheelRadius * 2 + 0.12);
  const innerWellZ = Math.max(0.32, Math.min(halfHull - 0.14, trackZ - spec.wheelWidth * 0.5 - 0.07));

  // Center rear & front profiles are recessed inside [-innerWellZ..innerWellZ] beneath trunk/hood panels
  // so opening the hinged hood/trunk reveals real recessed engine & trunk compartments with zero clipping!
  const rearClipCenterProfile: Array<[number, number]> = isBus
    ? [
        [-3.82, 0.42],
        [-3.80, 0.64],
        [-3.76, 0.64],
        [-3.76, 1.44],
        [doorRearX, 1.44],
        [doorRearX, 0.38],
      ]
    : isSuv
    ? [
        [-2.25, 0.36],
        [-2.20, 0.60],
        [-2.02, 0.60],
        [-2.00, 1.12],
        [doorRearX, 1.12],
        [doorRearX, 0.36],
      ]
    : isPolice
    ? [
        // Open pickup bed (*platón*) behind rear cab bulkhead at x = -0.88
        [-2.42, 0.36],
        [-2.42, 0.62],
        [-0.90, 0.62],
        [-0.86, 1.14],
        [doorRearX, 1.14],
        [doorRearX, 0.36],
      ]
    : isZapatico
    ? [
        [-1.68, 0.27],
        [-1.66, 0.52],
        [-1.56, 0.52],
        [-1.54, 0.96],
        [doorRearX, 0.96],
        [doorRearX, 0.27],
      ]
    : isWolverine
    ? [
        [-2.11, 0.30],
        [-2.12, 0.91],
        [-1.34, 0.99],
        [doorRearX, 0.99],
        [doorRearX, 0.30],
      ]
    : isMemeo
    ? [
        [-2.04, 0.28],
        [-2.05, 0.90],
        [-1.36, 0.96],
        [doorRearX, 0.96],
        [doorRearX, 0.28],
      ]
    : isSalanto
    ? [
        [-1.70, 0.26],
        [-1.71, 0.50],
        [-1.62, 0.50],
        [-1.60, 0.94],
        [doorRearX, 0.94],
        [doorRearX, 0.26],
      ]
    : [
        [-2.12, 0.28],
        [-2.08, 0.70],
        [-1.98, 0.62],
        [-1.34, 0.64],
        [-1.26, 0.96],
        [doorRearX, 0.96],
        [doorRearX, 0.28],
      ];

  const rearFenderOuterProfile: Array<[number, number]> = isBus
    ? [
        [-3.84, 0.42],
        [-3.82, 1.44],
        [doorRearX, 1.44],
        [doorRearX, 0.38],
      ]
    : isSuv
    ? [
        [-2.25, 0.36],
        [-2.2, 1.12],
        [doorRearX, 1.12],
        [doorRearX, 0.36],
      ]
    : isPolice
    ? [
        [-2.46, 0.36],
        [-2.46, 1.14],
        [doorRearX, 1.14],
        [doorRearX, 0.36],
      ]
    : isZapatico
    ? [
        [-1.68, 0.27],
        [-1.68, 0.56],
        [-1.60, 0.96],
        [doorRearX, 0.96],
        [doorRearX, 0.27],
      ]
    : isWolverine
    ? [
        [-2.11, 0.30],
        [-2.10, 0.94],
        [-1.34, 0.99],
        [doorRearX, 0.99],
        [doorRearX, 0.30],
      ]
    : isMemeo
    ? [
        [-2.03, 0.28],
        [-2.03, 0.92],
        [-1.36, 0.96],
        [doorRearX, 0.96],
        [doorRearX, 0.28],
      ]
    : isSalanto
    ? [
        [-1.70, 0.26],
        [-1.71, 0.54],
        [-1.62, 0.94],
        [doorRearX, 0.94],
        [doorRearX, 0.26],
      ]
    : [
        [-2.12, 0.28],
        [-2.08, 0.92],
        [-1.34, 0.96],
        [doorRearX, 0.96],
        [doorRearX, 0.28],
      ];

  const rearFenderProfile: Array<[number, number]> = [
    ...rearFenderOuterProfile,
    [rearAxleX + archHalfW, botY],
    [rearAxleX + archHalfW * 0.66, archTopY],
    [rearAxleX - archHalfW * 0.66, archTopY],
    [rearAxleX - archHalfW, botY],
  ];

  const frontClipCenterProfile: Array<[number, number]> = isBus
    ? [
        [doorFrontX, 0.38],
        [doorFrontX, 1.44],
        [3.74, 1.44],
        [3.80, 0.64],
        [3.86, 0.62],
        [3.76, 0.40],
      ]
    : isSuv
    ? [
        [doorFrontX, 0.36],
        [doorFrontX, 1.12],
        [1.16, 1.12],
        [1.24, 0.78],
        [2.10, 0.74],
        [2.18, 0.98],
        [2.3, 0.44],
        [2.15, 0.36],
      ]
    : isPolice
    ? [
        [doorFrontX, 0.36],
        [doorFrontX, 1.14],
        [1.18, 1.14],
        [1.28, 0.80],
        [2.32, 0.74],
        [2.42, 1.02],
        [2.48, 0.48],
        [2.38, 0.36],
      ]
    : isZapatico
    ? [
        [doorFrontX, 0.27],
        [doorFrontX, 0.96],
        [0.95, 0.96],
        [1.02, 0.64],
        [1.56, 0.56],
        [1.65, 0.68],
        [1.74, 0.38],
        [1.66, 0.27],
      ]
    : isWolverine
    ? [
        [doorFrontX, 0.30],
        [doorFrontX, 0.99],
        [0.98, 0.99],
        [1.06, 0.68],
        [1.98, 0.64],
        [2.08, 0.82],
        [2.10, 0.42],
        [2.04, 0.30],
      ]
    : isMemeo
    ? [
        [doorFrontX, 0.28],
        [doorFrontX, 0.96],
        [0.94, 0.96],
        [1.04, 0.66],
        [1.92, 0.61],
        [2.02, 0.80],
        [2.05, 0.40],
        [1.99, 0.28],
      ]
    : isSalanto
    ? [
        [doorFrontX, 0.26],
        [doorFrontX, 0.94],
        [0.94, 0.94],
        [1.04, 0.62],
        [1.62, 0.56],
        [1.70, 0.70],
        [1.73, 0.36],
        [1.66, 0.26],
      ]
    : [
        [doorFrontX, 0.28],
        [doorFrontX, 0.96],
        [1.08, 0.96],
        [1.16, 0.66],
        [1.96, 0.62],
        [2.05, 0.80],
        [2.16, 0.42],
        [2.05, 0.28],
      ];

  const frontFenderOuterProfile: Array<[number, number]> = isBus
    ? [
        [doorFrontX, 0.38],
        [doorFrontX, 1.44],
        [3.76, 1.44],
        [3.88, 0.68],
        [3.86, 0.44],
        [3.76, 0.38],
      ]
    : isSuv
    ? [
        [doorFrontX, 0.36],
        [doorFrontX, 1.12],
        [1.26, 1.12],
        [2.2, 1.02],
        [2.3, 0.44],
        [2.15, 0.36],
      ]
    : isPolice
    ? [
        [doorFrontX, 0.36],
        [doorFrontX, 1.14],
        [1.28, 1.14],
        [2.42, 1.05],
        [2.48, 0.48],
        [2.38, 0.36],
      ]
    : isZapatico
    ? [
        [doorFrontX, 0.27],
        [doorFrontX, 0.96],
        [0.96, 0.96],
        [1.66, 0.68],
        [1.74, 0.38],
        [1.66, 0.27],
      ]
    : isWolverine
    ? [
        [doorFrontX, 0.30],
        [doorFrontX, 0.99],
        [1.08, 0.99],
        [2.07, 0.84],
        [2.10, 0.42],
        [2.04, 0.30],
      ]
    : isMemeo
    ? [
        [doorFrontX, 0.28],
        [doorFrontX, 0.96],
        [1.04, 0.96],
        [2.00, 0.81],
        [2.05, 0.40],
        [1.99, 0.28],
      ]
    : isSalanto
    ? [
        [doorFrontX, 0.26],
        [doorFrontX, 0.94],
        [0.98, 0.94],
        [1.68, 0.72],
        [1.73, 0.36],
        [1.66, 0.26],
      ]
    : [
        [doorFrontX, 0.28],
        [doorFrontX, 0.96],
        [1.18, 0.96],
        [2.05, 0.84],
        [2.16, 0.42],
        [2.05, 0.28],
      ];

  const frontFenderProfile: Array<[number, number]> = isLargeBus
    ? frontFenderOuterProfile
    : [
        ...frontFenderOuterProfile,
        [frontAxleX + archHalfW, botY],
        [frontAxleX + archHalfW * 0.66, archTopY],
        [frontAxleX - archHalfW * 0.66, archTopY],
        [frontAxleX - archHalfW, botY],
      ];

  const sillProfile: Array<[number, number]> = [
    [doorRearX - 0.02, botY],
    [doorRearX - 0.02, sillY],
    [doorFrontX + 0.02, sillY],
    [doorFrontX + 0.02, botY],
  ];

  // Inner cabin tunnel stops short of the outer passenger door skin (`halfHull - doorThick`)
  // so the passenger door can swap independently to a predefined inward-dented panel!
  const tunnelZ = -0.14;
  const passengerInnerLimitZ = halfHull - doorThick - 0.02;
  const passengerDoorWallProfile: Array<[number, number]> = isLargeBus
    ? [
        [doorRearX - 0.04, sillY - 0.02],
        [doorRearX - 0.04, beltY],
        [doorFrontX + 0.04, beltY],
        [doorFrontX + 0.04, sillY - 0.02],
        [frontAxleX + archHalfW, sillY - 0.02],
        [frontAxleX + archHalfW * 0.66, archTopY],
        [frontAxleX - archHalfW * 0.66, archTopY],
        [frontAxleX - archHalfW, sillY - 0.02],
      ]
    : [
        [doorRearX - 0.04, sillY - 0.02],
        [doorRearX - 0.04, beltY],
        [doorFrontX + 0.04, beltY],
        [doorFrontX + 0.04, sillY - 0.02],
      ];

  const bodyParts: THREE.BufferGeometry[] = [
    makeExtrudedProfileBand(rearClipCenterProfile, -innerWellZ, innerWellZ, bevel * 0.8),
    makeExtrudedProfileBand(rearFenderProfile, -halfHull, -innerWellZ, bevel * 0.75),
    makeExtrudedProfileBand(rearFenderProfile, innerWellZ, halfHull, bevel * 0.75),
    makeExtrudedProfileBand(frontClipCenterProfile, -innerWellZ, innerWellZ, bevel * 0.8),
    makeExtrudedProfileBand(frontFenderProfile, -halfHull, -innerWellZ, bevel * 0.75),
    makeExtrudedProfileBand(frontFenderProfile, innerWellZ, halfHull, bevel * 0.75),
    makeExtrudedProfileBand(
      sillProfile,
      isLargeBus ? -innerWellZ : -halfHull,
      isLargeBus ? innerWellZ : halfHull,
      bevel * 0.7
    ),
    makeExtrudedProfileBand(passengerDoorWallProfile, tunnelZ, passengerInnerLimitZ, bevel * 0.7),
  ];

  const halfL = lengthM * 0.5;
  const halfW = widthM * 0.5;

  const driverSeatPos: [number, number, number] = isBus
    ? [2.75, 1.26, -0.56]
    : isPolice
    ? [0.06, 0.74, -0.39]
    : isSuv
    ? [-0.08, 0.72, -0.38]
    : isZapatico
    ? [-0.14, 0.58, -0.30]
    : [-0.14, 0.56, -0.36];

  const steeringWheelPos: [number, number, number] = [
    driverSeatPos[0] + 0.44,
    beltY + 0.06,
    driverSeatPos[2],
  ];

  const roofLen = roofFrontX - roofBackX;
  const roofCenterX = (roofFrontX + roofBackX) * 0.5;
  bodyParts.push(placed(new THREE.BoxGeometry(roofLen, 0.09, cabW - 0.06), roofCenterX, roofY, 0));
  if (isZapatico) {
    // Softly arched low-poly roof crown characteristic of the tall compact hatchback
    bodyParts.push(
      placed(new THREE.BoxGeometry(roofLen * 0.84, 0.055, cabW - 0.18), roofCenterX, roofY + 0.045, 0)
    );
  } else if (isWolverine) {
    // Gently domed 2nd-gen compact sedan roof crown + subtle integrated trunk spoiler lip (photos 2, 3, 4)
    bodyParts.push(
      placed(new THREE.BoxGeometry(roofLen * 0.88, 0.045, cabW - 0.16), roofCenterX, roofY + 0.038, 0),
      placed(new THREE.BoxGeometry(0.16, 0.04, cabW - 0.12), -2.04, 0.965, 0)
    );
  } else if (isMemeo) {
    // Smooth gently arched roofline matching the rounded compact sedan silhouette
    bodyParts.push(
      placed(new THREE.BoxGeometry(roofLen * 0.86, 0.042, cabW - 0.18), roofCenterX, roofY + 0.036, 0)
    );
  } else if (isSalanto) {
    // Gently arched sporty city-car roof crown (rear hatch spoiler rides trunkPivot!)
    bodyParts.push(
      placed(new THREE.BoxGeometry(roofLen * 0.86, 0.042, cabW - 0.16), roofCenterX, roofY + 0.035, 0)
    );
  } else if (isBus) {
    // Gently crowned Marcopolo Senior aerodynamic white roof cap
    bodyParts.push(
      placed(new THREE.BoxGeometry(roofLen - 0.18, 0.12, cabW - 0.22), roofCenterX - 0.02, roofY + 0.09, 0),
      placed(new THREE.BoxGeometry(roofLen - 0.58, 0.08, cabW - 0.56), roofCenterX - 0.05, roofY + 0.17, 0)
    );
  }

  const addPillarPart = (x0: number, y0: number, x1: number, y1: number, z: number, thickness = 0.085) => {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    bodyParts.push(
      placed(
        new THREE.BoxGeometry(thickness, len, thickness),
        (x0 + x1) * 0.5,
        (y0 + y1) * 0.5,
        z,
        0,
        0,
        -Math.atan2(dx, dy)
      )
    );
  };

  for (const side of [-1, 1]) {
    const pz = side * (halfCabW - 0.06);
    addPillarPart(cabFrontX - 0.04, beltY, roofFrontX - 0.04, roofY, pz, isBus ? 0.10 : 0.085);
    if (isBus) {
      // Sleek dark-window side bays with slim vertical structural mullions inside
      for (const bx of [-2.45, -1.15, 0.15, 1.45]) {
        addPillarPart(bx, beltY, bx, roofY, pz, 0.07);
      }
    } else if (isPolice) {
      // Double-cab B-pillar dividing front hinged door from rear crew door
      addPillarPart(doorRearX - 0.02, beltY, doorRearX - 0.02, roofY, pz, 0.085);
    } else if (isZapatico || isSalanto) {
      addPillarPart(doorRearX - 0.02, beltY, doorRearX - 0.02, roofY, pz, 0.075);
    } else {
      addPillarPart(roofCenterX - 0.06, beltY, roofCenterX - 0.06, roofY, pz, 0.075);
    }
    addPillarPart(
      cabBackX + 0.04,
      beltY,
      roofBackX + 0.04,
      roofY,
      pz,
      isZapatico || isPolice || isSalanto ? 0.115 : 0.095
    );
  }

  // Passenger (+Z) side mirror rides on passenger door assembly so side impacts dent it too!

  // 2. Interior dashboard, cabin floor/doorway jamb liners (both sides), & recessed engine/trunk tubs -> 1 draw call
  const interiorParts: THREE.BufferGeometry[] = [
    placed(new THREE.BoxGeometry(0.45, 0.24, cabW - 0.14), cabFrontX - 0.34, beltY - 0.04, 0),
    placed(
      new THREE.BoxGeometry(doorLen + 0.08, 0.06, halfHull - 0.16),
      (doorFrontX + doorRearX) * 0.5,
      sillY + 0.01,
      -(halfHull + 0.12) * 0.5
    ),
    placed(
      new THREE.BoxGeometry(0.05, beltY - sillY, 0.16),
      doorRearX,
      (beltY + sillY) * 0.5,
      -(halfHull - 0.12)
    ),
    placed(
      new THREE.BoxGeometry(0.05, beltY - sillY, 0.16),
      doorFrontX,
      (beltY + sillY) * 0.5,
      -(halfHull - 0.12)
    ),
    // Passenger-side inner jamb & sill liner visible behind bent-inward right door
    placed(
      new THREE.BoxGeometry(0.05, beltY - sillY, 0.14),
      doorRearX,
      (beltY + sillY) * 0.5,
      halfHull - 0.11
    ),
    placed(
      new THREE.BoxGeometry(0.05, beltY - sillY, 0.14),
      doorFrontX,
      (beltY + sillY) * 0.5,
      halfHull - 0.11
    ),
  ];

  // Dark trunk liner floor inside recessed trunk bay / rugged pickup bedliner inside platón
  if (!isLargeBus && !isSuv && !isZapatico && !isSalanto && !isPolice) {
    interiorParts.push(
      placed(new THREE.BoxGeometry(0.68, 0.06, innerWellZ * 1.85), -1.66, 0.67, 0)
    );
  } else if (isPolice) {
    // Open pickup bedliner floor + inner walls + front bed bulkhead liner
    interiorParts.push(
      placed(new THREE.BoxGeometry(1.50, 0.07, innerWellZ * 2.02), -1.66, 0.66, 0),
      placed(new THREE.BoxGeometry(1.50, 0.44, 0.055), -1.66, 0.89, -(innerWellZ + 0.01)),
      placed(new THREE.BoxGeometry(1.50, 0.44, 0.055), -1.66, 0.89, innerWellZ + 0.01),
      placed(new THREE.BoxGeometry(0.055, 0.44, innerWellZ * 2.02), -0.92, 0.89, 0)
    );
    // Subtle dark rear wheel-arch humps inside the open pickup bed
    for (const side of [-1, 1]) {
      interiorParts.push(
        placed(new THREE.BoxGeometry(0.64, 0.24, 0.18), rearAxleX, 0.78, side * (innerWellZ - 0.08))
      );
    }
  } else if (isSuv) {
    interiorParts.push(
      placed(new THREE.BoxGeometry(0.45, 0.08, innerWellZ * 1.85), -2.02, 0.63, 0)
    );
  } else if (isZapatico || isSalanto) {
    interiorParts.push(
      placed(new THREE.BoxGeometry(0.42, 0.07, innerWellZ * 1.85), -1.42, 0.54, 0)
    );
  }

  const interiorGeo = mergeNormalized(interiorParts);

  // 3. Front seats + headrests (+ passenger seat rows inside Bus La Valeria!) -> 1 draw call
  const seatParts: THREE.BufferGeometry[] = [];
  for (const sz of [-0.36, 0.36]) {
    const zPos = isLargeBus ? sz * 1.45 : isZapatico || isSalanto ? sz * 0.84 : sz;
    seatParts.push(
      placed(new THREE.BoxGeometry(0.14, 0.46, isZapatico || isSalanto ? 0.36 : 0.42), driverSeatPos[0] - 0.22, beltY + 0.06, zPos, 0, 0, 0.14)
    );
    seatParts.push(
      placed(new THREE.BoxGeometry(0.1, 0.14, isZapatico || isSalanto ? 0.20 : 0.22), driverSeatPos[0] - 0.26, beltY + 0.34, zPos)
    );
  }
  if (isBus) {
    for (const rx of [-2.8, -1.8, -0.8, 0.2, 1.2]) {
      for (const rz of [-0.62, 0.62]) {
        seatParts.push(placed(new THREE.BoxGeometry(0.16, 0.52, 0.58), rx, beltY + 0.14, rz));
      }
    }
  }

  // 4. Hinged Front Hood ("Capó") & Rear Trunk/Tailgate ("Cajuela") intact + predefined deformed geometries
  const hoodWidth = innerWellZ * 2 + bevel * 1.55;
  let hoodPos: [number, number, number];
  let hoodGeo: THREE.BufferGeometry;
  let hoodDamagedGeo: THREE.BufferGeometry;

  if (isLargeBus) {
    // Front radiator/hood access flap hinges at top cowl (recessed cleanly behind bus front livery & grilles!)
    hoodPos = [isBus ? 3.70 : 3.34, 1.41, 0];
    const hH = isBus ? 0.72 : 0.74;
    const hW = innerWellZ * 1.92;
    const hDepth = isBus ? 0.08 : 0.11;
    const hOffX = isBus ? 0.04 : 0.06;
    hoodGeo = makeDeformedBoxGeo(hDepth, hH, hW, 2, 4, 4, hOffX, -hH * 0.5, 0, (x, y, z, out) => {
      const drop = Math.max(0, -y / hH);
      out[0] = x + drop * (isBus ? 0.04 : 0.08);
      out[1] = y;
      out[2] = z;
    });
    hoodDamagedGeo = makeDeformedBoxGeo(hDepth, hH, hW, 3, 5, 5, hOffX, -hH * 0.5, 0, (x, y, z, out) => {
      const uY = clamp01(-y / hH);
      const uZ = z / Math.max(0.1, hW * 0.5);
      const dent = Math.sin(uY * Math.PI) * (0.09 + 0.03 * (1 - uZ * uZ));
      const buckle = Math.sin(uY * Math.PI * 2) * 0.03;
      out[0] = x + uY * 0.04 - dent;
      out[1] = y + (1 - uY) * 0.02 + buckle * 0.4;
      out[2] = z * (1 - 0.03 * Math.sin(uY * Math.PI));
    });
  } else {
    const hStartX = isSuv ? 1.18 : isPolice ? 1.16 : isZapatico ? 0.95 : isSalanto ? 0.94 : isMemeo ? 0.96 : isWolverine ? 1.00 : 1.10;
    const hEndX = isSuv ? 2.18 : isPolice ? 2.42 : isZapatico ? 1.66 : isSalanto ? 1.69 : isMemeo ? 2.01 : isWolverine ? 2.08 : 2.04;
    const hLen = hEndX - hStartX;
    const hDrop = isSuv ? -0.10 : isPolice ? -0.09 : isZapatico ? -0.24 : isSalanto ? -0.22 : isMemeo ? -0.155 : isWolverine ? -0.145 : -0.125;
    hoodPos = [hStartX, beltY - 0.02, 0];
    hoodGeo = makeDeformedBoxGeo(hLen, 0.055, hoodWidth, 6, 2, 4, hLen * 0.5, 0, 0, (x, y, z, out) => {
      const u = clamp01(x / hLen);
      const crown = (1 - Math.abs(z / Math.max(0.1, hoodWidth * 0.5)) * 0.6) * 0.018;
      out[0] = x;
      out[1] = y + u * hDrop + crown;
      out[2] = z;
    });
    hoodDamagedGeo = makeDeformedBoxGeo(
      hLen,
      0.06,
      hoodWidth,
      8,
      2,
      6,
      hLen * 0.5,
      0,
      0,
      (x, y, z, out) => {
        const u = clamp01(x / hLen);
        const zNorm = z / Math.max(0.1, hoodWidth * 0.5);
        // Classic GTA 3D-era crumpled hood: V-fold peak around mid-hood, crushed front lip pushed backward
        const creaseFold = Math.sin(Math.pow(u, 0.9) * Math.PI) * (0.125 - 0.025 * Math.abs(zNorm));
        const frontCrushX = -Math.pow(u, 1.8) * (0.12 + 0.025 * (1 - zNorm * zNorm));
        const tipDroop = u > 0.72 ? -(u - 0.72) * 0.16 : 0;
        const twist = Math.sin(u * Math.PI) * zNorm * 0.028;
        out[0] = x + frontCrushX;
        out[1] = y + u * hDrop + creaseFold + tipDroop + twist;
        out[2] = z * (1 + 0.04 * Math.sin(u * Math.PI));
      }
    );
  }

  let trunkPos: [number, number, number];
  let trunkGeo: THREE.BufferGeometry;
  let trunkDamagedGeo: THREE.BufferGeometry;
  let trunkTrimGeo: THREE.BufferGeometry | null = null;
  let trunkPlateGeo: THREE.BufferGeometry | null = null;
  const rearGlassOnTrunk = isSuv || isZapatico || isSalanto;

  if (isSuv || isZapatico || isSalanto) {
    // Full rear liftgate pivoted at top roof edge so opening the hatch lifts the rear glass too
    const hatchBotAbsX = isZapatico ? -1.66 : isSalanto ? -1.68 : -2.21;
    const hatchBotAbsY = isZapatico ? 0.52 : isSalanto ? 0.51 : 0.60;
    trunkPos = [roofBackX - 0.02, roofY - (isZapatico || isSalanto ? 0.04 : 0.05), 0];
    const hatchTopDx = cabBackX - trunkPos[0];
    const hatchBotDx = hatchBotAbsX - trunkPos[0];
    const hatchBotY = hatchBotAbsY - trunkPos[1];
    const hatchSpanY = -hatchBotY;
    const hatchW = innerWellZ * 2 + bevel * (isZapatico || isSalanto ? 1.15 : 1.45);
    // Lower tailgate door panel (beltY..0.60) + upper pillar framing around rear glass
    const intactLower = makeDeformedBoxGeo(
      0.11,
      beltY - hatchBotAbsY,
      hatchW,
      2,
      4,
      4,
      hatchBotDx + 0.06,
      (beltY + hatchBotAbsY) * 0.5 - trunkPos[1],
      0,
      (x, y, z, out) => {
        out[0] = x;
        out[1] = y;
        out[2] = z;
      }
    );
    const hatchPillarCenterX = (cabBackX + roofBackX) * 0.5 - trunkPos[0];
    const hatchPillarCenterY = (beltY + roofY) * 0.5 - trunkPos[1];
    const hatchPillarTiltZ = -Math.atan2(roofBackX - cabBackX, roofY - beltY);
    const hatchPillarLen = Math.hypot(roofBackX - cabBackX, roofY - beltY);
    const intactPillars = [
      placed(
        new THREE.BoxGeometry(0.08, 0.09, hatchW),
        roofBackX - trunkPos[0],
        roofY - trunkPos[1] - 0.01,
        0
      ),
      placed(
        new THREE.BoxGeometry(0.08, hatchPillarLen, 0.09),
        hatchPillarCenterX,
        hatchPillarCenterY,
        -(hatchW * 0.5 - 0.05),
        0,
        0,
        hatchPillarTiltZ
      ),
      placed(
        new THREE.BoxGeometry(0.08, hatchPillarLen, 0.09),
        hatchPillarCenterX,
        hatchPillarCenterY,
        hatchW * 0.5 - 0.05,
        0,
        0,
        hatchPillarTiltZ
      ),
    ];
    // Compact sporty body-colored rear roof spoiler lip on Mía Salanto (photos 2 & 5)
    if (isSalanto) {
      intactPillars.push(
        placed(
          new THREE.BoxGeometry(0.16, 0.055, hatchW - 0.08),
          roofBackX - trunkPos[0] - 0.06,
          roofY - trunkPos[1] + 0.025,
          0
        )
      );
    }
    trunkGeo = mergeNormalized([intactLower, ...intactPillars]);

    const dmgLower = makeDeformedBoxGeo(
      0.11,
      beltY - hatchBotAbsY,
      hatchW,
      3,
      5,
      5,
      hatchBotDx + 0.06,
      (beltY + hatchBotAbsY) * 0.5 - trunkPos[1],
      0,
      (x, y, z, out) => {
        const uY = clamp01((y - (hatchBotAbsY - trunkPos[1])) / Math.max(0.2, beltY - hatchBotAbsY));
        const uZ = z / Math.max(0.1, hatchW * 0.5);
        const dent = Math.sin(uY * Math.PI) * (0.11 + 0.04 * (1 - uZ * uZ));
        out[0] = x + dent;
        out[1] = y + (1 - uY) * 0.04;
        out[2] = z * (1 - 0.03 * Math.sin(uY * Math.PI));
      }
    );
    const dmgPillars = [
      placed(
        new THREE.BoxGeometry(0.08, 0.09, hatchW),
        roofBackX - trunkPos[0],
        roofY - trunkPos[1] - 0.01,
        0
      ),
      placed(
        new THREE.BoxGeometry(0.08, hatchPillarLen, 0.09),
        hatchPillarCenterX + 0.03,
        hatchPillarCenterY,
        -(hatchW * 0.5 - 0.05),
        0,
        0,
        hatchPillarTiltZ + 0.06
      ),
      placed(
        new THREE.BoxGeometry(0.08, hatchPillarLen, 0.09),
        hatchPillarCenterX + 0.03,
        hatchPillarCenterY,
        hatchW * 0.5 - 0.05,
        0,
        0,
        hatchPillarTiltZ - 0.04
      ),
    ];
    if (isSalanto) {
      dmgPillars.push(
        placed(
          new THREE.BoxGeometry(0.16, 0.055, hatchW - 0.08),
          roofBackX - trunkPos[0] - 0.06,
          roofY - trunkPos[1] + 0.025,
          0,
          0,
          0,
          0.08
        )
      );
    }
    trunkDamagedGeo = mergeNormalized([dmgLower, ...dmgPillars]);
    void hatchTopDx;
    if (isZapatico) {
      // Iconic horizontal black hatch handle/garnish strip just beneath rear glass
      trunkTrimGeo = mergeNormalized([
        placed(
          new THREE.BoxGeometry(0.04, 0.075, 0.62),
          hatchBotDx - 0.005,
          beltY - 0.035 - trunkPos[1],
          0
        ),
      ]);
      // Centered white rear license plate mounted directly on the liftgate
      trunkPlateGeo = mergeNormalized([
        placed(
          new THREE.BoxGeometry(0.028, 0.13, 0.30),
          hatchBotDx - 0.008,
          0.74 - trunkPos[1],
          0
        ),
      ]);
    } else if (isSalanto) {
      // Horizontal rear window wiper resting at bottom center of hatch glass (photos 2 & 5)
      trunkTrimGeo = mergeNormalized([
        placed(
          new THREE.BoxGeometry(0.03, 0.024, 0.42),
          cabBackX - trunkPos[0] - 0.028,
          beltY + 0.038 - trunkPos[1],
          -0.06,
          0.06,
          0,
          0
        ),
      ]);
    }
    void hatchSpanY;
  } else if (isLargeBus) {
    trunkPos = [isBus ? -3.77 : -3.40, 1.40, 0];
    const tH = isBus ? 0.78 : 0.76;
    const tW = innerWellZ * 1.9;
    const tOffX = isBus ? -0.02 : -0.03;
    trunkGeo = makeDeformedBoxGeo(0.10, tH, tW, 2, 4, 4, tOffX, -tH * 0.5, 0, (x, y, z, out) => {
      out[0] = x;
      out[1] = y;
      out[2] = z;
    });
    trunkDamagedGeo = makeDeformedBoxGeo(0.10, tH, tW, 3, 5, 5, tOffX, -tH * 0.5, 0, (x, y, z, out) => {
      const uY = clamp01(-y / tH);
      const uZ = z / Math.max(0.1, tW * 0.5);
      const dent = Math.sin(uY * Math.PI) * (0.10 + 0.03 * (1 - uZ * uZ));
      out[0] = x + dent;
      out[1] = y + (1 - uY) * 0.025;
      out[2] = z * (1 - 0.03 * Math.sin(uY * Math.PI));
    });
  } else if (isPolice) {
    // Bottom-hinged pickup tailgate swinging backward/downward cleanly (rear cab glass stays fixed!)
    trunkPos = [-2.42, 0.56, 0];
    const tgH = beltY - 0.56; // 0.58m tall
    const tgW = 1.48;
    trunkGeo = makeDeformedBoxGeo(0.11, tgH, tgW, 2, 4, 4, 0.0, tgH * 0.5, 0, (x, y, z, out) => {
      out[0] = x;
      out[1] = y;
      out[2] = z;
    });
    trunkDamagedGeo = makeDeformedBoxGeo(0.11, tgH, tgW, 3, 5, 5, 0.0, tgH * 0.5, 0, (x, y, z, out) => {
      const uY = clamp01(y / Math.max(0.1, tgH));
      const uZ = z / Math.max(0.1, tgW * 0.5);
      const dent = Math.sin(uY * Math.PI) * (0.10 + 0.035 * (1 - uZ * uZ));
      out[0] = x + dent;
      out[1] = y - Math.sin(uY * Math.PI) * 0.015;
      out[2] = z * (1 - 0.025 * Math.sin(uY * Math.PI));
    });
    // Black top rail trim & tailgate latch handle
    trunkTrimGeo = mergeNormalized([
      placed(new THREE.BoxGeometry(0.12, 0.045, tgW + 0.02), 0.0, tgH + 0.01, 0),
      placed(new THREE.BoxGeometry(0.035, 0.065, 0.22), -0.056, tgH - 0.085, 0),
    ]);
  } else {
    // Classic 3-box sedan/taxi trunk decklid ("cajuela") hinged at rear windshield base
    const tStartX = cabBackX; // -1.26
    const tEndX = -2.08;
    const tLen = tStartX - tEndX; // 0.82
    trunkPos = [tStartX, beltY - 0.02, 0];
    trunkGeo = makeDeformedBoxGeo(tLen, 0.055, hoodWidth, 6, 2, 4, -tLen * 0.5, 0, 0, (x, y, z, out) => {
      const u = clamp01(-x / tLen);
      out[0] = x;
      out[1] = y - u * 0.045;
      out[2] = z;
    });
    trunkDamagedGeo = makeDeformedBoxGeo(
      tLen,
      0.06,
      hoodWidth,
      8,
      2,
      6,
      -tLen * 0.5,
      0,
      0,
      (x, y, z, out) => {
        const u = clamp01(-x / tLen);
        const zNorm = z / Math.max(0.1, hoodWidth * 0.5);
        // Rear bumper impact buckles trunk lid forward (+X) and folds middle ridge upward (+Y)
        const creaseFold = Math.sin(Math.pow(u, 0.88) * Math.PI) * (0.115 - 0.02 * Math.abs(zNorm));
        const rearCrushX = Math.pow(u, 1.7) * (0.10 + 0.03 * (1 - zNorm * zNorm));
        const lipCurl = u > 0.78 ? (u - 0.78) * 0.14 : 0;
        const twist = Math.sin(u * Math.PI) * zNorm * -0.025;
        out[0] = x + rearCrushX;
        out[1] = y - u * 0.045 + creaseFold + lipCurl + twist;
        out[2] = z * (1 + 0.04 * Math.sin(u * Math.PI));
      }
    );
  }

  // 5. Translucent Glass split per window (front + rear + passenger full window + driver rear quarter glass)
  const fdx = roofFrontX - cabFrontX;
  const fdy = roofY - beltY;
  const fLen = Math.hypot(fdx, fdy);
  const frontGlassGeo = mergeNormalized([
    placed(
      new THREE.PlaneGeometry(cabW - 0.14, fLen),
      (cabFrontX + roofFrontX) * 0.5,
      (beltY + roofY) * 0.5,
      0,
      Math.atan2(fdx, fdy),
      Math.PI / 2,
      0,
      'YXZ'
    ),
  ]);
  const brokenFrontGlassGeo = makeBrokenWindowRimGeo([
    [cabFrontX, beltY + 0.02, -(halfCabW - 0.07)],
    [cabFrontX, beltY + 0.02, halfCabW - 0.07],
    [roofFrontX, roofY - 0.03, halfCabW - 0.07],
    [roofFrontX, roofY - 0.03, -(halfCabW - 0.07)],
  ]);

  const bdx = roofBackX - cabBackX;
  const bdy = roofY - beltY;
  const bLen = Math.hypot(bdx, bdy);
  const rgOffX = rearGlassOnTrunk ? -trunkPos[0] : 0;
  const rgOffY = rearGlassOnTrunk ? -trunkPos[1] : 0;
  const rearGlassGeo = mergeNormalized([
    placed(
      new THREE.PlaneGeometry(cabW - 0.16, bLen),
      (cabBackX + roofBackX) * 0.5 + rgOffX,
      (beltY + roofY) * 0.5 + rgOffY,
      0,
      -Math.atan2(bdx, bdy),
      -Math.PI / 2,
      0,
      'YXZ'
    ),
  ]);
  const brokenRearGlassGeo = makeBrokenWindowRimGeo([
    [cabBackX + rgOffX, beltY + 0.02 + rgOffY, -(halfCabW - 0.08)],
    [cabBackX + rgOffX, beltY + 0.02 + rgOffY, halfCabW - 0.08],
    [roofBackX + rgOffX, roofY - 0.03 + rgOffY, halfCabW - 0.08],
    [roofBackX + rgOffX, roofY - 0.03 + rgOffY, -(halfCabW - 0.08)],
  ]);

  const sideWinShape = new THREE.Shape();
  sideWinShape.moveTo(cabBackX + 0.08, beltY + 0.02);
  sideWinShape.lineTo(cabFrontX - 0.08, beltY + 0.02);
  sideWinShape.lineTo(roofFrontX - 0.04, roofY - 0.03);
  sideWinShape.lineTo(roofBackX + 0.04, roofY - 0.03);
  sideWinShape.closePath();
  const rightGlassZ = halfCabW - 0.04;
  const rightGlassGeo = mergeNormalized([
    placed(new THREE.ShapeGeometry(sideWinShape), 0, 0, rightGlassZ),
  ]);
  const brokenRightGlassGeo = makeBrokenWindowRimGeo([
    [cabBackX + 0.08, beltY + 0.02, rightGlassZ],
    [cabFrontX - 0.08, beltY + 0.02, rightGlassZ],
    [roofFrontX - 0.04, roofY - 0.03, rightGlassZ],
    [roofBackX + 0.04, roofY - 0.03, rightGlassZ],
  ]);

  // Rear fixed glass on driver side (-Z) behind the door
  let leftQuarterGlassGeo: THREE.BufferGeometry | null = null;
  let brokenLeftQuarterGlassGeo: THREE.BufferGeometry | null = null;
  if (doorRearX > cabBackX + 0.15) {
    const leftGlassZ = -(halfCabW - 0.04);
    const rearLeftWin = new THREE.Shape();
    rearLeftWin.moveTo(cabBackX + 0.08, beltY + 0.02);
    rearLeftWin.lineTo(doorRearX - 0.03, beltY + 0.02);
    rearLeftWin.lineTo(doorRearX - 0.03, roofY - 0.03);
    rearLeftWin.lineTo(roofBackX + 0.04, roofY - 0.03);
    rearLeftWin.closePath();
    leftQuarterGlassGeo = mergeNormalized([
      placed(new THREE.ShapeGeometry(rearLeftWin), 0, 0, leftGlassZ),
    ]);
    brokenLeftQuarterGlassGeo = makeBrokenWindowRimGeo([
      [cabBackX + 0.08, beltY + 0.02, leftGlassZ],
      [doorRearX - 0.03, beltY + 0.02, leftGlassZ],
      [doorRearX - 0.03, roofY - 0.03, leftGlassZ],
      [roofBackX + 0.04, roofY - 0.03, leftGlassZ],
    ]);
  }

  // Helper: smooth inward door dent profile keeping hinge edge (uX = 0) flush and buckling middle inward
  const doorDentAt = (uX: number, uY: number): number => {
    const spanX = Math.sin(Math.pow(clamp01(uX), 0.92) * Math.PI);
    const spanY = 0.52 + 0.48 * Math.sin(clamp01(uY) * Math.PI);
    return 0.155 * spanX * spanY;
  };

  // Hinged Driver Door Geometry (-Z side, hinged at [doorFrontX, 0, doorHingeZ], extending -X)
  const doorH = beltY - sillY;
  const doorBodyParts: THREE.BufferGeometry[] = [
    placed(
      new THREE.BoxGeometry(doorLen - 0.03, doorH, doorThick),
      -doorLen * 0.5,
      (beltY + sillY) * 0.5,
      0
    ),
    placed(
      new THREE.BoxGeometry(0.055, roofY - beltY - 0.02, 0.05),
      -doorLen + 0.04,
      (beltY + roofY) * 0.5,
      halfHull - halfCabW + 0.01
    ),
  ];
  if (!isLargeBus) {
    doorBodyParts.push(
      placed(new THREE.BoxGeometry(0.14, 0.1, 0.18), -0.06, beltY + 0.06, -0.1)
    );
  }

  // Predefined deformed Left Driver Door (dented & folded inward toward +Z!)
  const doorBodyDamagedParts: THREE.BufferGeometry[] = [
    makeDeformedBoxGeo(
      doorLen - 0.03,
      doorH,
      doorThick,
      6,
      4,
      2,
      -doorLen * 0.5,
      (beltY + sillY) * 0.5,
      0,
      (x, y, z, out) => {
        const uX = clamp01(-x / doorLen);
        const uY = clamp01((y - sillY) / Math.max(0.1, doorH));
        const dentZ = doorDentAt(uX, uY);
        const creasePinchY = Math.sin(uX * Math.PI) * 0.018 * Math.sin(uY * Math.PI * 2);
        out[0] = x;
        out[1] = y + creasePinchY;
        out[2] = z + dentZ;
      }
    ),
    placed(
      new THREE.BoxGeometry(0.055, roofY - beltY - 0.02, 0.05),
      -doorLen + 0.04,
      (beltY + roofY) * 0.5,
      halfHull - halfCabW + 0.075,
      0.11,
      0,
      0.04
    ),
  ];
  if (!isLargeBus) {
    doorBodyDamagedParts.push(
      placed(new THREE.BoxGeometry(0.14, 0.1, 0.18), -0.06, beltY + 0.04, -0.04, 0.18, 0.16, -0.14)
    );
  }

  const doorTrimParts: THREE.BufferGeometry[] = [
    placed(
      new THREE.BoxGeometry(0.16, 0.045, 0.04),
      -doorLen + 0.19,
      beltY - 0.12,
      -doorThick * 0.5 - 0.012
    ),
    placed(
      new THREE.BoxGeometry(doorLen - 0.04, 0.04, 0.06),
      -doorLen * 0.5,
      beltY + 0.01,
      halfHull - halfCabW + 0.02
    ),
  ];
  const doorTrimDamagedParts: THREE.BufferGeometry[] = [
    placed(
      new THREE.BoxGeometry(0.16, 0.045, 0.04),
      -doorLen + 0.19,
      beltY - 0.12,
      -doorThick * 0.5 - 0.012 + doorDentAt(0.8, 0.78),
      0,
      -0.14,
      0.04
    ),
    makeDeformedBoxGeo(
      doorLen - 0.04,
      0.04,
      0.06,
      5,
      1,
      1,
      -doorLen * 0.5,
      beltY + 0.01,
      halfHull - halfCabW + 0.02,
      (x, y, z, out) => {
        const uX = clamp01(-x / doorLen);
        out[0] = x;
        out[1] = y - Math.sin(uX * Math.PI) * 0.02;
        out[2] = z + doorDentAt(uX, 0.95) * 0.72;
      }
    ),
  ];

  // Passenger (+Z) Door intact + predefined inward-dented (-Z) geometries mounted at rightDoorPos
  const rightDoorBodyParts: THREE.BufferGeometry[] = [
    placed(
      new THREE.BoxGeometry(doorLen - 0.02, doorH, doorThick),
      -doorLen * 0.5,
      (beltY + sillY) * 0.5,
      0
    ),
  ];
  const rightDoorBodyDamagedParts: THREE.BufferGeometry[] = [
    makeDeformedBoxGeo(
      doorLen - 0.02,
      doorH,
      doorThick,
      6,
      4,
      2,
      -doorLen * 0.5,
      (beltY + sillY) * 0.5,
      0,
      (x, y, z, out) => {
        const uX = clamp01(-x / doorLen);
        const uY = clamp01((y - sillY) / Math.max(0.1, doorH));
        const dentZ = doorDentAt(uX, uY);
        const creasePinchY = Math.sin(uX * Math.PI) * 0.018 * Math.sin(uY * Math.PI * 2);
        out[0] = x;
        out[1] = y + creasePinchY;
        out[2] = z - dentZ;
      }
    ),
  ];
  if (!isLargeBus) {
    rightDoorBodyParts.push(
      placed(new THREE.BoxGeometry(0.14, 0.1, 0.18), -0.06, beltY + 0.06, 0.1)
    );
    rightDoorBodyDamagedParts.push(
      placed(new THREE.BoxGeometry(0.14, 0.1, 0.18), -0.06, beltY + 0.04, 0.04, -0.18, -0.16, -0.14)
    );
  }

  const rightDoorTrimParts: THREE.BufferGeometry[] = [
    placed(
      new THREE.BoxGeometry(0.16, 0.045, 0.04),
      -doorLen + 0.19,
      beltY - 0.12,
      doorThick * 0.5 + 0.012
    ),
  ];
  const rightDoorTrimDamagedParts: THREE.BufferGeometry[] = [
    placed(
      new THREE.BoxGeometry(0.16, 0.045, 0.04),
      -doorLen + 0.19,
      beltY - 0.12,
      doorThick * 0.5 + 0.012 - doorDentAt(0.8, 0.78),
      0,
      0.14,
      0.04
    ),
  ];

  // Door glass shape (matches cab roofline slope on front edge)
  const winFrontTopX = Math.min(0, roofFrontX - doorFrontX);
  const doorWinShape = new THREE.Shape();
  const doorGlassZ = halfHull - halfCabW + 0.015;
  const doorWinCorners: Array<[number, number, number]> = [
    [-doorLen + 0.04, beltY + 0.02, doorGlassZ],
    [-0.04, beltY + 0.02, doorGlassZ],
  ];
  doorWinShape.moveTo(-doorLen + 0.04, beltY + 0.02);
  doorWinShape.lineTo(-0.04, beltY + 0.02);
  if (winFrontTopX < -0.06) {
    doorWinShape.lineTo(-0.04, beltY + (roofY - beltY) * 0.45);
    doorWinShape.lineTo(winFrontTopX, roofY - 0.03);
    doorWinCorners.push([-0.04, beltY + (roofY - beltY) * 0.45, doorGlassZ]);
    doorWinCorners.push([winFrontTopX, roofY - 0.03, doorGlassZ]);
  } else {
    doorWinShape.lineTo(-0.04, roofY - 0.03);
    doorWinCorners.push([-0.04, roofY - 0.03, doorGlassZ]);
  }
  doorWinCorners.push([-doorLen + 0.04, roofY - 0.03, doorGlassZ]);
  doorWinShape.lineTo(-doorLen + 0.04, roofY - 0.03);
  doorWinShape.closePath();
  const doorGlassGeo = mergeNormalized([
    placed(new THREE.ShapeGeometry(doorWinShape), 0, 0, doorGlassZ),
  ]);
  const brokenDoorGlassGeo = makeBrokenWindowRimGeo(doorWinCorners);

  // 6. Dark trim, engine bay detail, recessed inner wheel-well liners & chrome parts -> 1 draw call each!
  const darkTrimParts: THREE.BufferGeometry[] =
    isZapatico || isPolice || isBus || isWolverine || isMemeo || isSalanto
      ? []
      : [
          placed(new THREE.BoxGeometry(0.22, 0.24, widthM * 0.96), -halfL + 0.04, 0.36, 0),
          placed(new THREE.BoxGeometry(0.08, 0.24, widthM * 0.48), halfL - 0.02, 0.62, 0),
        ];
  const chromeParts: THREE.BufferGeometry[] = [
    placed(
      new THREE.CylinderGeometry(isSalanto ? 0.032 : 0.045, isSalanto ? 0.032 : 0.045, isSalanto ? 0.16 : 0.24, 8),
      isBus ? -3.84 : isZapatico ? -1.70 : isSalanto ? -1.68 : isPolice ? -2.42 : -halfL - 0.02,
      isPolice ? 0.30 : isSalanto ? 0.25 : 0.24,
      halfW * 0.55,
      0,
      0,
      Math.PI / 2
    ),
  ];

  // Engine block & radiator visible when front hood opens!
  if (!isLargeBus) {
    const engX = isSuv ? 1.64 : isPolice ? 1.78 : isZapatico ? 1.28 : isSalanto ? 1.27 : 1.56;
    const engY = isSuv ? 0.86 : isPolice ? 0.90 : isZapatico ? 0.66 : isSalanto ? 0.58 : 0.72;
    darkTrimParts.push(
      placed(new THREE.BoxGeometry(isZapatico || isSalanto ? 0.38 : isPolice ? 0.68 : 0.56, 0.18, innerWellZ * 1.15), engX, engY - 0.02, 0),
      placed(new THREE.BoxGeometry(0.08, 0.18, innerWellZ * 1.45), engX + (isZapatico || isSalanto ? 0.24 : isPolice ? 0.46 : 0.38), engY, 0)
    );
    chromeParts.push(
      placed(new THREE.BoxGeometry(isZapatico || isSalanto ? 0.26 : 0.38, 0.068, 0.28), engX - 0.02, engY + 0.09, 0),
      placed(new THREE.CylinderGeometry(0.048, 0.048, 0.20, 8), engX + 0.08, engY + 0.075, 0.16, 0, 0, Math.PI / 2)
    );
  } else if (isBus) {
    // Upper slatted dark grille + lower intake bumper grille + stainless sun visor + lower chrome bumper bar
    darkTrimParts.push(
      placed(new THREE.BoxGeometry(0.08, 0.14, 1.38), 3.85, 1.18, 0),
      placed(new THREE.BoxGeometry(0.08, 0.21, 1.24), 3.85, 0.565, 0),
      placed(new THREE.BoxGeometry(0.11, 0.12, 1.88), -3.86, 0.44, 0),
      // Front mudflaps behind front & rear axles
      placed(new THREE.BoxGeometry(0.04, 0.30, 0.30), frontAxleX - archHalfW - 0.02, 0.36, -trackZ),
      placed(new THREE.BoxGeometry(0.04, 0.30, 0.30), frontAxleX - archHalfW - 0.02, 0.36, trackZ),
      placed(new THREE.BoxGeometry(0.04, 0.30, 0.30), rearAxleX - archHalfW - 0.02, 0.36, -trackZ),
      placed(new THREE.BoxGeometry(0.04, 0.30, 0.30), rearAxleX - archHalfW - 0.02, 0.36, trackZ),
      // Dual tall pantograph wipers angled cleanly along the sloped panoramic windshield
      placed(new THREE.BoxGeometry(0.034, 0.70, 0.034), 3.635, 1.82, -0.38, 0.22, 0, Math.atan2(cabFrontX - roofFrontX, roofY - beltY), 'YXZ'),
      placed(new THREE.BoxGeometry(0.034, 0.70, 0.034), 3.635, 1.82, 0.38, 0.22, 0, Math.atan2(cabFrontX - roofFrontX, roofY - beltY), 'YXZ'),
      // Rear dark rounded window frame surround + bottom bumper step trim
      placed(new THREE.BoxGeometry(0.07, 0.08, 2.12), -3.76, beltY + 0.03, 0),
      placed(new THREE.BoxGeometry(0.07, 0.10, 2.12), -3.40, roofY - 0.03, 0),
      placed(new THREE.BoxGeometry(0.07, roofY - beltY, 0.11), -3.58, (beltY + roofY) * 0.5, -1.03, 0, 0, Math.atan2(cabBackX - roofBackX, roofY - beltY)),
      placed(new THREE.BoxGeometry(0.07, roofY - beltY, 0.11), -3.58, (beltY + roofY) * 0.5, 1.03, 0, 0, Math.atan2(cabBackX - roofBackX, roofY - beltY))
    );
    // Bold Marcopolo Senior dark-framed upper side window bands (continuous horizontal sliding mullions)
    for (const side of [-1, 1]) {
      const gz = side * (halfCabW + 0.008);
      darkTrimParts.push(
        placed(new THREE.BoxGeometry(cabFrontX - cabBackX - 0.14, 0.06, 0.03), (cabFrontX + cabBackX) * 0.5, beltY + 0.03, gz),
        placed(new THREE.BoxGeometry(cabFrontX - cabBackX - 0.18, 0.055, 0.03), (cabFrontX + cabBackX) * 0.5 - 0.08, roofY - 0.04, gz),
        // Sliding lower pane horizontal divider bar (classic Colombian buseta detail)
        placed(new THREE.BoxGeometry(5.65, 0.04, 0.025), -0.82, beltY + 0.42, gz)
      );
      // Dark vertical window bay mullions lining up with structural pillars
      for (const mx of [-3.70, -2.45, -1.15, 0.15, 1.45]) {
        darkTrimParts.push(
          placed(new THREE.BoxGeometry(0.08, roofY - beltY - 0.02, 0.035), mx, (beltY + roofY) * 0.5, gz)
        );
      }
      // Signature overhanging curved tubular bus side-view mirrors (photos 1, 3, 6)
      darkTrimParts.push(
        placed(new THREE.BoxGeometry(0.46, 0.055, 0.055), 3.68, 2.46, side * (halfCabW + 0.09), 0, side * -0.18, 0),
        placed(new THREE.BoxGeometry(0.05, 0.34, 0.05), 3.88, 2.30, side * (halfCabW + 0.16)),
        placed(new THREE.BoxGeometry(0.11, 0.42, 0.18), 3.89, 2.02, side * (halfCabW + 0.18))
      );
    }
    // Right (+Z) curbside front & rear folding passenger door frames (hollow glazed bays so seats/interior show through!)
    for (const dxCenter of [-3.14, 2.74]) {
      const dz = halfHull + 0.014;
      darkTrimParts.push(
        // Left & right vertical jambs + center folding seam + top header + bottom sill + waist rail
        placed(new THREE.BoxGeometry(0.08, 2.08, 0.05), dxCenter - 0.42, 1.49, dz),
        placed(new THREE.BoxGeometry(0.08, 2.08, 0.05), dxCenter + 0.42, 1.49, dz),
        placed(new THREE.BoxGeometry(0.055, 2.04, 0.06), dxCenter, 1.49, dz + 0.004),
        placed(new THREE.BoxGeometry(0.92, 0.09, 0.05), dxCenter, 2.49, dz),
        placed(new THREE.BoxGeometry(0.92, 0.12, 0.05), dxCenter, 0.51, dz),
        placed(new THREE.BoxGeometry(0.88, 0.08, 0.055), dxCenter, 1.16, dz)
      );
    }
    // Chrome/stainless sun visor over windshield (raised cleanly clear of CALDAS!) + lower chrome bumper bar (photo 3) + round emblem
    chromeParts.push(
      placed(new THREE.BoxGeometry(0.14, 0.15, 2.02), 3.40, roofY + 0.08, 0, 0, 0, 0.12),
      placed(new THREE.BoxGeometry(0.08, 0.09, 2.06), 3.96, 0.43, 0),
      placed(new THREE.CylinderGeometry(0.085, 0.085, 0.04, 14), 3.89, 0.92, 0, 0, 0, Math.PI / 2),
      placed(new THREE.BoxGeometry(0.04, 0.045, 0.96), 3.895, 1.18, 0)
    );
    // Compact white/silver rooftop AC / ventilation hatch (photo 2)
    bodyParts.push(
      placed(new THREE.BoxGeometry(0.95, 0.16, 0.88), 0.72, roofY + 0.23, 0)
    );
  } else {
    darkTrimParts.push(
      placed(new THREE.BoxGeometry(0.06, 0.58, innerWellZ * 1.55), 3.36, 1.02, 0)
    );
    chromeParts.push(
      placed(new THREE.BoxGeometry(0.04, 0.38, innerWellZ * 1.1), 3.38, 1.05, 0)
    );
  }

  for (const ax of [frontAxleX, rearAxleX]) {
    for (const side of [-1, 1]) {
      darkTrimParts.push(
        placed(
          new THREE.BoxGeometry(archHalfW * 1.75, archTopY - botY + 0.06, 0.05),
          ax,
          (archTopY + botY) * 0.5 + 0.02,
          side * (innerWellZ + 0.02)
        )
      );
    }
  }

  if (isSuv) {
    darkTrimParts.push(placed(new THREE.BoxGeometry(2.1, 0.09, 1.35), -0.6, roofY + 0.09, 0));
    darkTrimParts.push(placed(new THREE.BoxGeometry(0.22, 0.24, widthM * 0.96), halfL - 0.04, 0.36, 0));
  } else if (isPolice) {
    // Wide dark pickup front grille + chrome crossbar + black lower center bumper + air dam
    darkTrimParts.push(
      placed(new THREE.BoxGeometry(0.11, 0.25, 1.14), 2.46, 0.86, 0),
      placed(new THREE.BoxGeometry(0.16, 0.24, widthM * 0.96), 2.46, 0.48, 0),
      placed(new THREE.BoxGeometry(0.09, 0.13, 0.20), 2.50, 0.56, -0.74),
      placed(new THREE.BoxGeometry(0.09, 0.13, 0.20), 2.50, 0.56, 0.74),
      // Black rear step bumper + tow hitch bar
      placed(new THREE.BoxGeometry(0.20, 0.19, widthM * 0.96), -2.47, 0.43, 0),
      placed(new THREE.BoxGeometry(0.18, 0.07, 0.11), -2.56, 0.34, 0),
      // Black top bed-rail caps along left and right walls of open pickup bed (*platón*)
      placed(new THREE.BoxGeometry(1.56, 0.045, 0.19), -1.68, beltY + 0.022, -(innerWellZ + halfHull) * 0.5),
      placed(new THREE.BoxGeometry(1.56, 0.045, 0.19), -1.68, beltY + 0.022, (innerWellZ + halfHull) * 0.5),
      // Front windshield wipers resting at cowl
      placed(new THREE.BoxGeometry(0.035, 0.025, 0.50), 1.14, beltY + 0.04, -0.26, 0, -0.14, 0),
      placed(new THREE.BoxGeometry(0.035, 0.025, 0.48), 1.14, beltY + 0.04, 0.28, 0, -0.14, 0)
    );
    // Chrome grille bar, rear bumper corner caps, tow hitch ball, and iconic silver tubular cab-protector roll bar!
    chromeParts.push(
      placed(new THREE.BoxGeometry(0.04, 0.045, 1.08), 2.52, 0.88, 0),
      placed(new THREE.BoxGeometry(0.21, 0.17, 0.34), -2.48, 0.43, -(widthM * 0.5 - 0.19)),
      placed(new THREE.BoxGeometry(0.21, 0.17, 0.34), -2.48, 0.43, widthM * 0.5 - 0.19),
      placed(new THREE.SphereGeometry(0.042, 8, 6), -2.62, 0.39, 0),
      // Tubular silver roll bar behind rear cab window (top crossbar + twin vertical inner bars)
      placed(new THREE.CylinderGeometry(0.034, 0.034, 1.56, 8), -0.96, 1.88, 0, Math.PI / 2, 0, 0),
      placed(new THREE.CylinderGeometry(0.026, 0.026, 0.72, 8), -0.96, 1.52, -0.32),
      placed(new THREE.CylinderGeometry(0.026, 0.026, 0.72, 8), -0.96, 1.52, 0.32)
    );
    for (const side of [-1, 1]) {
      // Side running boards (estribos) below both front & rear double-cab doors
      darkTrimParts.push(
        placed(new THREE.BoxGeometry(1.88, 0.065, 0.19), 0.02, 0.35, side * (halfHull + 0.06)),
        // Rear crew door handle (front door handles live on hinged doorPivot!)
        placed(new THREE.BoxGeometry(0.15, 0.045, 0.04), -0.66, beltY - 0.13, side * (halfHull + 0.015)),
        // Black pickup mudflaps behind front & rear wheel arches
        placed(new THREE.BoxGeometry(0.035, 0.24, 0.25), frontAxleX - archHalfW - 0.02, 0.36, side * (trackZ - 0.02)),
        placed(new THREE.BoxGeometry(0.035, 0.26, 0.25), rearAxleX - archHalfW - 0.02, 0.37, side * (trackZ - 0.02)),
        // Lower black door protection molding strip on fixed rear cab door
        placed(new THREE.BoxGeometry(0.74, 0.075, 0.035), -0.49, 0.62, side * (halfHull + 0.008))
      );
      // Roll bar side uprights + rear diagonal braces anchored cleanly from top crossbar down to bed rails
      const braceTopX = -0.96;
      const braceTopY = 1.87;
      const braceBotX = -1.58;
      const braceBotY = 1.15;
      const braceDx = braceTopX - braceBotX;
      const braceDy = braceTopY - braceBotY;
      chromeParts.push(
        placed(new THREE.CylinderGeometry(0.034, 0.034, 0.74, 8), -0.96, 1.51, side * 0.78),
        placed(
          new THREE.CylinderGeometry(0.03, 0.03, Math.hypot(braceDx, braceDy), 8),
          (braceTopX + braceBotX) * 0.5,
          (braceTopY + braceBotY) * 0.5,
          side * 0.78,
          0,
          0,
          -Math.atan2(braceDx, braceDy)
        )
      );
    }
  } else if (isZapatico) {
    // Black lower front intake + twin corner bumper guard pads (leaving yellow center for plate!)
    darkTrimParts.push(
      placed(new THREE.BoxGeometry(0.09, 0.085, 1.24), 1.71, 0.32, 0),
      placed(new THREE.BoxGeometry(0.10, 0.09, 0.42), 1.72, 0.44, -0.53),
      placed(new THREE.BoxGeometry(0.10, 0.09, 0.42), 1.72, 0.44, 0.53),
      // Centered dark inverted-trapezoid grille
      placed(new THREE.BoxGeometry(0.08, 0.11, 0.48), 1.69, 0.62, 0),
      placed(new THREE.BoxGeometry(0.08, 0.06, 0.34), 1.70, 0.545, 0),
      // Black lower rear bumper molding strip
      placed(new THREE.BoxGeometry(0.11, 0.10, widthM * 0.94), -1.69, 0.32, 0),
      // Front windshield wipers resting cleanly at base of tall glass
      placed(new THREE.BoxGeometry(0.03, 0.025, 0.44), 0.92, beltY + 0.04, -0.22, 0, -0.14, 0),
      placed(new THREE.BoxGeometry(0.03, 0.025, 0.42), 0.92, beltY + 0.04, 0.26, 0, -0.14, 0)
    );
    // Thin chrome crossbar across the dark inverted-trapezoid front grille
    chromeParts.push(placed(new THREE.BoxGeometry(0.03, 0.028, 0.40), 1.735, 0.615, 0));
  } else if (isWolverine) {
    // Body-colored modern bumpers with slim matte-black lower lip chin & rear diffuser (built below)
    darkTrimParts.push(placed(new THREE.BoxGeometry(0.08, 0.045, 1.56), 2.12, 0.31, 0));
  } else if (isMemeo) {
    // Smooth body-colored bumpers with slim lower shadow chin & rear apron lip (matching reference photos)
    darkTrimParts.push(
      placed(new THREE.BoxGeometry(0.075, 0.042, 1.44), 2.06, 0.295, 0),
      placed(new THREE.BoxGeometry(0.075, 0.042, 1.44), -2.06, 0.295, 0)
    );
  } else if (isSalanto) {
    // Rear matte-black lower bumper diffuser + slim lower front chin lip (photos 3, 4, 5)
    darkTrimParts.push(
      placed(new THREE.BoxGeometry(0.095, 0.095, 1.32), -1.715, 0.315, 0),
      placed(new THREE.BoxGeometry(0.075, 0.038, 1.24), 1.72, 0.278, 0)
    );
  } else {
    chromeParts.push(placed(new THREE.BoxGeometry(0.22, 0.24, widthM * 0.96), halfL - 0.04, 0.36, 0));
  }

  // 7. Headlights & Taillights
  const headlightParts: THREE.BufferGeometry[] = [];
  const taillightParts: THREE.BufferGeometry[] = [];
  const busAmberParts: THREE.BufferGeometry[] = [];
  const busReverseParts: THREE.BufferGeometry[] = [];
  const busRedAccentParts: THREE.BufferGeometry[] = [];
  const rearFaceX = isBus ? -3.86 : isPolice ? -2.475 : isSuv ? -2.285 : isZapatico ? -1.705 : -2.155;
  for (const side of [-1, 1]) {
    if (isBus) {
      // Swept Marcopolo Senior almond teardrop headlights (dual round lamps completely clear of white fenders!)
      darkTrimParts.push(
        placed(new THREE.BoxGeometry(0.08, 0.18, 0.36), 3.855, 0.79, side * 0.62, side * 0.22, 0, 0)
      );
      headlightParts.push(
        placed(new THREE.CylinderGeometry(0.068, 0.068, 0.055, 12), 3.892, 0.775, side * 0.54, 0, 0, Math.PI / 2),
        placed(new THREE.CylinderGeometry(0.062, 0.062, 0.055, 12), 3.892, 0.815, side * 0.695, 0, 0, Math.PI / 2)
      );
      // Iconic tall smoked vertical rear taillight pillars (proud of rear white corners — photo 5 structure ONLY!)
      darkTrimParts.push(
        placed(new THREE.BoxGeometry(0.09, 0.88, 0.24), -3.868, 1.02, side * 0.96)
      );
      // Top circular amber turn lamp
      busAmberParts.push(
        placed(new THREE.CylinderGeometry(0.068, 0.068, 0.036, 12), -3.916, 1.24, side * 0.96, 0, 0, Math.PI / 2),
        // Upper front amber roof corner marker lights (photos 1 & 3)
        placed(new THREE.BoxGeometry(0.09, 0.09, 0.11), 3.44, 2.66, side * 1.00)
      );
      // Middle circular clear reverse lamp
      busReverseParts.push(
        placed(new THREE.CylinderGeometry(0.062, 0.062, 0.036, 12), -3.916, 1.02, side * 0.96, 0, 0, Math.PI / 2)
      );
      // Bottom circular glowing red brake/tail lamp
      taillightParts.push(
        placed(new THREE.CylinderGeometry(0.072, 0.072, 0.036, 12), -3.916, 0.78, side * 0.96, 0, 0, Math.PI / 2)
      );
      // Side amber marker lamps along lower white skirt (well clear of SWX 254 side plate!)
      for (const mx of [-1.18, 0.30, 1.24]) {
        busAmberParts.push(
          placed(new THREE.BoxGeometry(0.10, 0.055, 0.025), mx, 0.55, side * (halfHull + 0.014))
        );
      }
      // Subtle lower red fog/reflector corner pod on front bumper (photos 3 & 4)
      busRedAccentParts.push(
        placed(new THREE.BoxGeometry(0.06, 0.09, 0.22), 3.855, 0.56, side * 0.79)
      );
    } else if (isZapatico) {
      // Wide-set tall low-poly headlights + lower corner fog lamps
      headlightParts.push(
        placed(new THREE.BoxGeometry(0.14, 0.20, 0.33), 1.66, 0.62, side * 0.49),
        placed(new THREE.BoxGeometry(0.05, 0.06, 0.09), 1.745, 0.32, side * 0.49)
      );
      // Tall vertical corner taillights flanking the steep rear hatch
      darkTrimParts.push(
        placed(new THREE.BoxGeometry(0.078, 0.36, 0.19), rearFaceX + 0.03, spec.taillightY, side * spec.taillightZ)
      );
      taillightParts.push(
        placed(new THREE.BoxGeometry(0.032, 0.32, 0.16), rearFaceX - 0.025, spec.taillightY, side * spec.taillightZ)
      );
    } else if (isPolice) {
      // High pickup headlights + lower bumper fog lights
      headlightParts.push(
        placed(new THREE.BoxGeometry(0.13, 0.18, 0.36), 2.43, 0.87, side * 0.72),
        placed(new THREE.BoxGeometry(0.05, 0.08, 0.10), 2.53, 0.56, side * 0.74)
      );
      // Tall vertical red corner taillights flanking the pickup tailgate
      darkTrimParts.push(
        placed(new THREE.BoxGeometry(0.085, 0.42, 0.19), rearFaceX + 0.03, 0.88, side * 0.84)
      );
      taillightParts.push(
        placed(new THREE.BoxGeometry(0.035, 0.38, 0.16), rearFaceX - 0.025, 0.88, side * 0.84)
      );
    } else if (isWolverine) {
      // Signature wide angular swept headlights flanking the horizontal chrome grille bar (photos 1 & 2)
      darkTrimParts.push(
        placed(new THREE.BoxGeometry(0.16, 0.145, 0.38), 2.09, 0.725, side * 0.63, 0, side * -0.18, 0)
      );
      headlightParts.push(
        placed(new THREE.BoxGeometry(0.11, 0.105, 0.32), 2.14, 0.725, side * 0.62, 0, side * -0.18, 0),
        // Round glowing warm fog lamps inside black lower bumper bezels (photo 1)
        placed(new THREE.CylinderGeometry(0.046, 0.046, 0.055, 12), 2.162, 0.415, side * 0.65, 0, 0, Math.PI / 2)
      );
      // Iconic chunky boxy wraparound red-and-clear rear taillights proud of beveled rear corners (photos 3 & 4!)
      darkTrimParts.push(
        placed(new THREE.BoxGeometry(0.16, 0.285, 0.285), -2.115, 0.77, side * 0.69)
      );
      taillightParts.push(
        placed(new THREE.BoxGeometry(0.06, 0.255, 0.255), -2.18, 0.77, side * 0.69),
        // Twin slim horizontal red corner reflectors on the lower rear bumper (photos 3 & 4)
        placed(new THREE.BoxGeometry(0.04, 0.044, 0.25), -2.168, 0.385, side * 0.62)
      );
      // Crisp bright white/clear center reverse-turn rectangle nested inside the red taillight border!
      busReverseParts.push(
        placed(new THREE.BoxGeometry(0.036, 0.125, 0.13), -2.202, 0.77, side * 0.69)
      );
    } else if (isMemeo) {
      // Signature split-level headlights: clear upper housing + wide horizontal AMBER turn-signal bar underneath (photos 2 & 4!)
      darkTrimParts.push(
        placed(new THREE.BoxGeometry(0.16, 0.145, 0.36), 2.02, 0.735, side * 0.58, 0, side * -0.18, 0),
        placed(new THREE.BoxGeometry(0.13, 0.068, 0.35), 2.035, 0.635, side * 0.585, 0, side * -0.18, 0)
      );
      headlightParts.push(
        placed(new THREE.BoxGeometry(0.11, 0.115, 0.32), 2.068, 0.74, side * 0.575, 0, side * -0.18, 0)
      );
      busAmberParts.push(
        placed(new THREE.BoxGeometry(0.11, 0.052, 0.33), 2.078, 0.635, side * 0.58, 0, side * -0.18, 0)
      );
      // Iconic compact red taillights with crisp white/clear horizontal lower reverse bar (photo 3!)
      darkTrimParts.push(
        placed(new THREE.BoxGeometry(0.16, 0.255, 0.27), -2.045, 0.76, side * 0.66)
      );
      taillightParts.push(
        placed(new THREE.BoxGeometry(0.06, 0.168, 0.24), -2.108, 0.80, side * 0.66)
      );
      busReverseParts.push(
        placed(new THREE.BoxGeometry(0.058, 0.066, 0.236), -2.11, 0.682, side * 0.66)
      );
    } else if (isSalanto) {
      // Oversized swept-back city-car headlights tucked cleanly into the front fenders (photos 3 & 4!)
      darkTrimParts.push(
        placed(new THREE.BoxGeometry(0.15, 0.142, 0.305), 1.628, 0.708, side * 0.53, 0, side * -0.22, 0)
      );
      headlightParts.push(
        placed(new THREE.BoxGeometry(0.11, 0.128, 0.275), 1.682, 0.708, side * 0.525, 0, side * -0.22, 0),
        // Signature vertical front corner fog lamps inside upright black pods (photos 3 & 4!)
        placed(new THREE.BoxGeometry(0.04, 0.125, 0.082), 1.755, 0.455, side * 0.60)
      );
      // Tall upright crescent rear taillights cleanly proud of the rear corner pillars (photos 2 & 5!)
      darkTrimParts.push(
        placed(new THREE.BoxGeometry(0.11, 0.415, 0.155), -1.635, 0.875, side * 0.665)
      );
      taillightParts.push(
        placed(new THREE.BoxGeometry(0.04, 0.29, 0.135), -1.678, 0.818, side * 0.665),
        // Twin tall vertical lower rear bumper corner reflectors (red top / white reverse bottom!)
        placed(new THREE.BoxGeometry(0.04, 0.088, 0.082), -1.755, 0.43, side * 0.64)
      );
      busAmberParts.push(
        placed(new THREE.BoxGeometry(0.04, 0.105, 0.135), -1.678, 1.022, side * 0.665)
      );
      busReverseParts.push(
        placed(new THREE.BoxGeometry(0.04, 0.054, 0.082), -1.755, 0.352, side * 0.64)
      );
    } else {
      headlightParts.push(
        placed(new THREE.BoxGeometry(0.1, 0.16, 0.32), halfL - 0.03, 0.64, side * (halfW * 0.66))
      );
      darkTrimParts.push(
        placed(new THREE.BoxGeometry(0.072, 0.14, 0.30), rearFaceX + 0.02, spec.taillightY, side * spec.taillightZ)
      );
      taillightParts.push(
        placed(new THREE.BoxGeometry(0.03, 0.12, 0.27), rearFaceX - 0.035, spec.taillightY, side * spec.taillightZ)
      );
    }
  }
  if (isBus) {
    // High-mounted slim red third brake light centered beneath the rear window (photo 5)
    taillightParts.push(placed(new THREE.BoxGeometry(0.035, 0.05, 0.42), -3.868, 1.44, 0));
    // Lower chrome bumper bar amber LED segments proud of bumper face (photo 3)
    for (const az of [-0.72, -0.36, 0, 0.36, 0.72]) {
      busAmberParts.push(placed(new THREE.BoxGeometry(0.03, 0.042, 0.22), 4.006, 0.43, az));
    }
  }

  let extraTireGeo: THREE.BufferGeometry | null = null;
  let extraSignGeo: THREE.BufferGeometry | null = null;
  let extraBandGeo: THREE.BufferGeometry | null = null;
  let plateGeo: THREE.BufferGeometry | null = null;
  let yellowPlateGeo: THREE.BufferGeometry | null = null;
  let policeLimeGeo: THREE.BufferGeometry | null = null;
  let policeNavyGeo: THREE.BufferGeometry | null = null;
  let policeUnitDecalGeo: THREE.BufferGeometry | null = null;
  let policeTailgateDecalGeo: THREE.BufferGeometry | null = null;
  let policeDoorDecalLeftGeo: THREE.BufferGeometry | null = null;
  let policeDoorDecalLeftDamagedGeo: THREE.BufferGeometry | null = null;
  let policeDoorDecalRightGeo: THREE.BufferGeometry | null = null;
  let policeDoorDecalRightDamagedGeo: THREE.BufferGeometry | null = null;
  let busSideRightGeo: THREE.BufferGeometry | null = null;
  let busSideLeftGeo: THREE.BufferGeometry | null = null;
  let busFrontBannerGeo: THREE.BufferGeometry | null = null;
  let busFrontNoseGeo: THREE.BufferGeometry | null = null;
  let busRearDecalGeo: THREE.BufferGeometry | null = null;
  let busAmberLightGeo: THREE.BufferGeometry | null = null;
  let busReverseLightGeo: THREE.BufferGeometry | null = null;
  let busRedAccentGeo: THREE.BufferGeometry | null = null;
  let busPlateGeo: THREE.BufferGeometry | null = null;
  let wolverineRearBadgeGeo: THREE.BufferGeometry | null = null;
  let wolverinePlateGeo: THREE.BufferGeometry | null = null;
  let memeoRearBadgeGeo: THREE.BufferGeometry | null = null;
  let memeoPlateGeo: THREE.BufferGeometry | null = null;
  let memeoBowtieGeo: THREE.BufferGeometry | null = null;
  let salantoRearBadgeGeo: THREE.BufferGeometry | null = null;
  let salantoFrontEmblemGeo: THREE.BufferGeometry | null = null;
  let salantoPlateGeo: THREE.BufferGeometry | null = null;
  let doorBandGeo: THREE.BufferGeometry | null = null;
  let doorBandDamagedGeo: THREE.BufferGeometry | null = null;
  let rightDoorBandGeo: THREE.BufferGeometry | null = null;
  let rightDoorBandDamagedGeo: THREE.BufferGeometry | null = null;
  let sirenRedGeo: THREE.BufferGeometry | null = null;
  let sirenBlueGeo: THREE.BufferGeometry | null = null;

  const addSplitSideBandBoth = (
    parts: THREE.BufferGeometry[],
    xMin: number,
    xMax: number,
    yCenter: number,
    h: number
  ) => {
    for (const sideSign of [-1, 1]) {
      const zFace = sideSign * (halfHull + 0.005);
      if (doorRearX > xMin + 0.05) {
        const rLen = doorRearX - xMin;
        parts.push(
          placed(new THREE.BoxGeometry(rLen, h, 0.04), xMin + rLen * 0.5, yCenter, zFace)
        );
      }
      if (xMax > doorFrontX + 0.05) {
        const fBandLen = xMax - doorFrontX;
        parts.push(
          placed(new THREE.BoxGeometry(fBandLen, h, 0.04), doorFrontX + fBandLen * 0.5, yCenter, zFace)
        );
      }
    }
  };

  const makeDoorStripePair = (yCenter: number, h: number, leftSide: boolean, damaged: boolean) => {
    const zSign = leftSide ? -1 : 1;
    const zBase = zSign * (doorThick * 0.5 + 0.006);
    if (!damaged) {
      return mergeNormalized([
        placed(new THREE.BoxGeometry(doorLen - 0.04, h, 0.04), -doorLen * 0.5, yCenter, zBase),
      ]);
    }
    const uY = clamp01((yCenter - sillY) / Math.max(0.1, doorH));
    return makeDeformedBoxGeo(
      doorLen - 0.04,
      h,
      0.04,
      6,
      1,
      1,
      -doorLen * 0.5,
      yCenter,
      zBase,
      (x, y, z, out) => {
        const uX = clamp01(-x / doorLen);
        const dentZ = doorDentAt(uX, uY);
        out[0] = x;
        out[1] = y - Math.sin(uX * Math.PI) * 0.015;
        out[2] = z + (leftSide ? dentZ : -dentZ);
      }
    );
  };

  if (kind === 'taxi') {
    extraSignGeo = mergeNormalized([placed(new THREE.BoxGeometry(0.28, 0.16, 0.56), -0.14, roofY + 0.12, 0)]);
    addSplitSideBandBoth(darkTrimParts, -1.4, 1.2, 0.68, 0.09);
    doorTrimParts.push(
      placed(new THREE.BoxGeometry(doorLen - 0.04, 0.09, 0.04), -doorLen * 0.5, 0.68, -doorThick * 0.5 - 0.005)
    );
    doorTrimDamagedParts.push(makeDoorStripePair(0.68, 0.09, true, true));
    rightDoorTrimParts.push(
      placed(new THREE.BoxGeometry(doorLen - 0.04, 0.09, 0.04), -doorLen * 0.5, 0.68, doorThick * 0.5 + 0.005)
    );
    rightDoorTrimDamagedParts.push(makeDoorStripePair(0.68, 0.09, false, true));
  } else if (kind === 'zapatico') {
    // Compact white taxi dome near front roof edge above windshield
    extraSignGeo = mergeNormalized([
      placed(new THREE.BoxGeometry(0.22, 0.085, 0.24), roofFrontX - 0.08, roofY + 0.09, 0),
    ]);
    // Thin black lower side rub strip running cleanly across rear fenders, front doors, and front fenders
    addSplitSideBandBoth(darkTrimParts, -0.78, 0.78, 0.50, 0.052);
    doorTrimParts.push(
      placed(new THREE.BoxGeometry(doorLen - 0.03, 0.052, 0.04), -doorLen * 0.5, 0.50, -doorThick * 0.5 - 0.005)
    );
    doorTrimDamagedParts.push(makeDoorStripePair(0.50, 0.052, true, true));
    rightDoorTrimParts.push(
      placed(new THREE.BoxGeometry(doorLen - 0.03, 0.052, 0.04), -doorLen * 0.5, 0.50, doorThick * 0.5 + 0.005)
    );
    rightDoorTrimDamagedParts.push(makeDoorStripePair(0.50, 0.052, false, true));
    // Rear door handles (5-door taxi look)
    for (const sideSign of [-1, 1]) {
      darkTrimParts.push(
        placed(new THREE.BoxGeometry(0.14, 0.042, 0.035), -0.62, beltY - 0.12, sideSign * (halfHull + 0.012))
      );
    }
    // Front centered license plate + minimalist side taxi plate stencil panels on rear doors
    plateGeo = mergeNormalized([
      placed(new THREE.BoxGeometry(0.03, 0.12, 0.30), 1.745, 0.44, 0),
      placed(new THREE.BoxGeometry(0.32, 0.14, 0.018), -0.58, 0.69, -(halfHull + 0.006)),
      placed(new THREE.BoxGeometry(0.32, 0.14, 0.018), -0.58, 0.69, halfHull + 0.006),
    ]);
  } else if (kind === 'police') {
    // Helper to scale plane UV.x proportionally so 2-row blue/neon-lime checkerboard stays crisp true squares!
    const makeScaledCheckerPlane = (
      len: number,
      h: number,
      cx: number,
      cy: number,
      cz: number,
      ry: number
    ) => {
      const g = new THREE.PlaneGeometry(len, h);
      const uv = g.getAttribute('uv') as THREE.BufferAttribute;
      const repeats = Math.max(0.5, len / 0.36);
      for (let i = 0; i < uv.count; i++) {
        uv.setX(i, uv.getX(i) * repeats);
      }
      uv.needsUpdate = true;
      return placed(g, cx, cy, cz, 0, ry, 0);
    };

    const makeDeformedSidePlane = (
      len: number,
      h: number,
      segX: number,
      segY: number,
      cx: number,
      cy: number,
      cz: number,
      leftSide: boolean,
      repeatU: number,
      damaged: boolean
    ) => {
      const g = new THREE.PlaneGeometry(len, h, segX, segY);
      if (repeatU !== 1) {
        const uv = g.getAttribute('uv') as THREE.BufferAttribute;
        for (let i = 0; i < uv.count; i++) {
          uv.setX(i, uv.getX(i) * repeatU);
        }
        uv.needsUpdate = true;
      }
      const ry = leftSide ? Math.PI : 0;
      placed(g, cx, cy, cz, 0, ry, 0);
      if (damaged) {
        const pos = g.getAttribute('position') as THREE.BufferAttribute;
        for (let i = 0; i < pos.count; i++) {
          const px = pos.getX(i);
          const py = pos.getY(i);
          const uX = clamp01(-px / doorLen);
          const uY = clamp01((py - sillY) / Math.max(0.1, doorH));
          const dentZ = doorDentAt(uX, uY);
          pos.setXYZ(i, px, py - Math.sin(uX * Math.PI) * 0.014, pos.getZ(i) + (leftSide ? dentZ : -dentZ));
        }
        pos.needsUpdate = true;
        g.computeVertexNormals();
      }
      return g;
    };

    // Continuous 2-row Colombian Police checkerboard battenburg band at upper beltline (y = 1.00, h = 0.21)
    const chkY = 1.00;
    const chkH = 0.21;
    const bandParts: THREE.BufferGeometry[] = [];
    for (const sideSign of [-1, 1]) {
      const ry = sideSign < 0 ? Math.PI : 0;
      const zFace = sideSign * (halfHull + 0.014);
      // Rear bed + fixed rear crew door section (-2.44 .. doorRearX)
      const rearSegLen = doorRearX - -2.44;
      bandParts.push(makeScaledCheckerPlane(rearSegLen, chkH, -2.44 + rearSegLen * 0.5, chkY, zFace, ry));
      // Front fender section (doorFrontX .. 2.36)
      const frontSegLen = 2.36 - doorFrontX;
      bandParts.push(makeScaledCheckerPlane(frontSegLen, chkH, doorFrontX + frontSegLen * 0.5, chkY, zFace, ry));
    }
    extraBandGeo = mergeNormalized(bandParts);

    // Checkerboard section riding on each hinged front door (dents & swings WITH the door!)
    const doorChkRepeat = (doorLen - 0.03) / 0.36;
    doorBandGeo = mergeNormalized([
      makeDeformedSidePlane(doorLen - 0.03, chkH, 4, 1, -doorLen * 0.5, chkY, -(doorThick * 0.5 + 0.014), true, doorChkRepeat, false),
    ]);
    doorBandDamagedGeo = mergeNormalized([
      makeDeformedSidePlane(doorLen - 0.03, chkH, 6, 2, -doorLen * 0.5, chkY, -(doorThick * 0.5 + 0.014), true, doorChkRepeat, true),
    ]);
    rightDoorBandGeo = mergeNormalized([
      makeDeformedSidePlane(doorLen - 0.03, chkH, 4, 1, -doorLen * 0.5, chkY, doorThick * 0.5 + 0.014, false, doorChkRepeat, false),
    ]);
    rightDoorBandDamagedGeo = mergeNormalized([
      makeDeformedSidePlane(doorLen - 0.03, chkH, 6, 2, -doorLen * 0.5, chkY, doorThick * 0.5 + 0.014, false, doorChkRepeat, true),
    ]);

    // Lower front door rub strip (aligns cleanly with rear door molding)
    doorTrimParts.push(
      placed(new THREE.BoxGeometry(doorLen - 0.04, 0.075, 0.035), -doorLen * 0.5, 0.62, -(doorThick * 0.5 + 0.008))
    );
    doorTrimDamagedParts.push(makeDoorStripePair(0.62, 0.075, true, true));
    rightDoorTrimParts.push(
      placed(new THREE.BoxGeometry(doorLen - 0.04, 0.075, 0.035), -doorLen * 0.5, 0.62, doorThick * 0.5 + 0.008)
    );
    rightDoorTrimDamagedParts.push(makeDoorStripePair(0.62, 0.075, false, true));

    // Colombian flag + blue "POLICÍA" door decal on front doors (moves & dents cleanly with hinged door!)
    // Also add navy-blue upper window-frame & A/B/C-pillar trims matching both reference photos
    const decalW = 0.86;
    const decalH = 0.22;
    const decalY = 0.785;
    policeDoorDecalLeftGeo = mergeNormalized([
      makeDeformedSidePlane(decalW, decalH, 4, 1, -doorLen * 0.5, decalY, -(doorThick * 0.5 + 0.016), true, 1, false),
    ]);
    policeDoorDecalLeftDamagedGeo = mergeNormalized([
      makeDeformedSidePlane(decalW, decalH, 6, 2, -doorLen * 0.5, decalY, -(doorThick * 0.5 + 0.016), true, 1, true),
    ]);
    policeDoorDecalRightGeo = mergeNormalized([
      makeDeformedSidePlane(decalW, decalH, 4, 1, -doorLen * 0.5, decalY, doorThick * 0.5 + 0.016, false, 1, false),
    ]);
    policeDoorDecalRightDamagedGeo = mergeNormalized([
      makeDeformedSidePlane(decalW, decalH, 6, 2, -doorLen * 0.5, decalY, doorThick * 0.5 + 0.016, false, 1, true),
    ]);

    // Patrol unit number ("51-0546") cleanly behind the rear pickup wheel arch
    policeUnitDecalGeo = mergeNormalized([
      placed(new THREE.PlaneGeometry(0.42, 0.12), -2.23, 0.80, -(halfHull + 0.015), 0, Math.PI, 0),
      placed(new THREE.PlaneGeometry(0.42, 0.12), -2.23, 0.80, halfHull + 0.015, 0, 0, 0),
    ]);

    // Bold diagonal red/neon-yellow chevron stripes + dark header "POLICÍA" on the rear tailgate (rides trunkPivot!)
    const tgH = beltY - 0.56;
    const tgW = 1.48;
    policeTailgateDecalGeo = mergeNormalized([
      placed(new THREE.PlaneGeometry(tgW - 0.04, tgH - 0.04), -0.062, tgH * 0.5, 0, 0, -Math.PI / 2, 0),
    ]);

    // Neon-lime/yellow front bumper corner pods (around fog lights) + subtle rear corner tip accents
    const limeParts: THREE.BufferGeometry[] = [];
    for (const side of [-1, 1]) {
      limeParts.push(
        placed(new THREE.BoxGeometry(0.24, 0.25, 0.36), 2.41, 0.59, side * 0.79),
        placed(new THREE.BoxGeometry(0.18, 0.11, 0.12), -2.42, 0.44, side * (halfHull + 0.008))
      );
    }
    policeLimeGeo = mergeNormalized(limeParts);

    // Navy-blue A/B/C pillar & upper window-frame header accent wrapping the double cab
    const navyParts: THREE.BufferGeometry[] = [];
    for (const side of [-1, 1]) {
      const pz = side * (halfCabW - 0.025);
      // Upper roof side rail strip
      navyParts.push(placed(new THREE.BoxGeometry(roofLen + 0.02, 0.075, 0.06), roofCenterX, roofY - 0.01, pz));
      // B-pillar outer navy strip
      navyParts.push(placed(new THREE.BoxGeometry(0.11, roofY - beltY, 0.045), doorRearX - 0.02, (beltY + roofY) * 0.5, pz));
      // C-pillar outer navy accent
      const cx = (cabBackX + roofBackX) * 0.5 + 0.04;
      const tilt = -Math.atan2(roofBackX - cabBackX, roofY - beltY);
      navyParts.push(placed(new THREE.BoxGeometry(0.13, Math.hypot(roofBackX - cabBackX, roofY - beltY), 0.045), cx, (beltY + roofY) * 0.5, pz, 0, 0, tilt));
      // A-pillar outer navy accent
      const ax = (cabFrontX + roofFrontX) * 0.5 - 0.04;
      const aTilt = -Math.atan2(roofFrontX - cabFrontX, roofY - beltY);
      navyParts.push(placed(new THREE.BoxGeometry(0.10, Math.hypot(roofFrontX - cabFrontX, roofY - beltY), 0.045), ax, (beltY + roofY) * 0.5, pz, 0, 0, aTilt));
    }
    policeNavyGeo = mergeNormalized(navyParts);

    // Bright yellow Colombian license plates on front and rear step bumpers
    yellowPlateGeo = mergeNormalized([
      placed(new THREE.BoxGeometry(0.032, 0.14, 0.34), 2.55, 0.48, 0),
      placed(new THREE.BoxGeometry(0.032, 0.13, 0.32), -2.575, 0.44, 0),
    ]);

    // Low-profile red/blue roof LED lightbar mounted cleanly atop the double cab
    darkTrimParts.push(placed(new THREE.BoxGeometry(0.24, 0.065, 1.14), 0.08, roofY + 0.068, 0));
    sirenRedGeo = mergeNormalized([placed(new THREE.BoxGeometry(0.20, 0.095, 0.48), 0.08, roofY + 0.125, -0.28)]);
    sirenBlueGeo = mergeNormalized([placed(new THREE.BoxGeometry(0.20, 0.095, 0.48), 0.08, roofY + 0.125, 0.28)]);
  } else if (kind === 'suv') {
    // Spare tire rides on SUV trunkPivot so it swings open with the rear tailgate!
    extraTireGeo = mergeNormalized([
      placed(
        tireGeo.clone(),
        -halfL - 0.08 - trunkPos[0],
        1.04 - trunkPos[1],
        0,
        0,
        Math.PI / 2,
        Math.PI / 2,
        'XYZ',
        0.95,
        0.95,
        0.95
      ),
    ]);
  } else if (kind === 'bus') {
    // Signature La Valeria bold crimson waist stripe + thin lower skirt stripe along doors & front corners
    const bandParts: THREE.BufferGeometry[] = [];
    for (const sideSign of [-1, 1]) {
      const zFace = sideSign * (halfHull + 0.008);
      // Front corner extension ahead of doors (3.32..3.76)
      bandParts.push(
        placed(new THREE.BoxGeometry(0.44, 0.15, 0.03), 3.54, 0.805, zFace),
        placed(new THREE.BoxGeometry(0.44, 0.065, 0.03), 3.54, 0.485, zFace)
      );
    }
    extraBandGeo = mergeNormalized(bandParts);
    doorBandGeo = makeDoorStripePair(0.805, 0.15, true, false);
    doorBandDamagedGeo = makeDoorStripePair(0.805, 0.15, true, true);
    rightDoorBandGeo = makeDoorStripePair(0.805, 0.15, false, false);
    rightDoorBandDamagedGeo = makeDoorStripePair(0.805, 0.15, false, true);

    // Side La Valeria livery decal planes spanning [-3.78 .. 2.02] (len = 5.80m, y = 0.40..1.44)
    busSideRightGeo = mergeNormalized([
      placed(new THREE.PlaneGeometry(5.80, 1.04), -0.88, 0.92, halfHull + 0.016, 0, 0, 0),
    ]);
    busSideLeftGeo = mergeNormalized([
      placed(new THREE.PlaneGeometry(5.80, 1.04), -0.88, 0.92, -(halfHull + 0.016), 0, Math.PI, 0),
    ]);

    // Front panoramic windshield "CALDAS" banner & route card slightly in front of frontGlassGeo
    busFrontBannerGeo = mergeNormalized([
      placed(
        new THREE.PlaneGeometry(cabW - 0.18, fLen - 0.04),
        (cabFrontX + roofFrontX) * 0.5 + 0.014,
        (beltY + roofY) * 0.5 + 0.004,
        0,
        Math.atan2(fdx, fdy),
        Math.PI / 2,
        0,
        'YXZ'
      ),
    ]);

    // Front white nose livery plane ("026" fleet numbers + Marcopolo badge + emblem + red eyebrow)
    busFrontNoseGeo = mergeNormalized([
      placed(new THREE.PlaneGeometry(2.04, 0.94), 3.852, 0.94, 0, 0, Math.PI / 2, 0),
    ]);

    // Rear lower bulkhead decal plane (LA VALERIA + red stripe + twin 026 ovals — fits cleanly between taillight pillars!)
    busRearDecalGeo = mergeNormalized([
      placed(new THREE.PlaneGeometry(1.68, 0.92), -3.858, 0.96, 0, 0, -Math.PI / 2, 0),
    ]);

    busAmberLightGeo = mergeNormalized(busAmberParts);
    busReverseLightGeo = mergeNormalized(busReverseParts);
    busRedAccentGeo = mergeNormalized(busRedAccentParts);

    // Colombian public-service white license plates (physical backing + crisp embossed SWX 254 / CALDAS decal)
    plateGeo = mergeNormalized([
      placed(new THREE.BoxGeometry(0.03, 0.15, 0.36), 3.895, 0.56, 0),
      placed(new THREE.BoxGeometry(0.03, 0.15, 0.36), -3.868, 0.56, 0),
    ]);
    busPlateGeo = mergeNormalized([
      placed(new THREE.PlaneGeometry(0.35, 0.145), 3.914, 0.56, 0, 0, Math.PI / 2, 0),
      placed(new THREE.PlaneGeometry(0.35, 0.145), -3.886, 0.56, 0, 0, -Math.PI / 2, 0),
    ]);
  } else if (kind === 'wolverine') {
    // Signature glossy black upper grille, wide lower air intake, fog-light bezels, rear diffuser, black B-pillars, handles & angled roof antenna
    // Outer beveled body faces: front nose ≈ +2.145, rear trunk ≈ -2.164
    const gParts: THREE.BufferGeometry[] = [
      // Front upper grille + lower wide bumper intake
      placed(new THREE.BoxGeometry(0.09, 0.145, 0.90), 2.125, 0.725, 0),
      placed(new THREE.BoxGeometry(0.09, 0.115, 0.98), 2.13, 0.39, 0),
      // Front diamond emblem dark hollow center (nested inside bright chrome diamond!)
      placed(new THREE.BoxGeometry(0.036, 0.056, 0.056), 2.18, 0.725, 0, Math.PI / 4, 0, 0),
      // Rear matte-black lower bumper diffuser + trunk keyhole dot
      placed(new THREE.BoxGeometry(0.095, 0.09, 1.54), -2.128, 0.328, 0),
      placed(new THREE.CylinderGeometry(0.019, 0.019, 0.04, 10), -2.172, 0.665, 0, 0, 0, Math.PI / 2),
      // Rear diamond emblem dark inner hollow center
      placed(new THREE.BoxGeometry(0.032, 0.048, 0.048), -2.178, 0.845, 0, Math.PI / 4, 0, 0),
      // Short angled black roof antenna perched above the windshield center (photos 1 & 2)
      placed(new THREE.CylinderGeometry(0.010, 0.013, 0.28, 6), 0.30, roofY + 0.14, 0, 0, 0, 0.56),
      // Front windshield wipers resting cleanly at cowl
      placed(new THREE.BoxGeometry(0.03, 0.02, 0.44), 0.96, beltY + 0.02, -0.22, 0, -0.12, 0),
      placed(new THREE.BoxGeometry(0.03, 0.02, 0.42), 0.96, beltY + 0.02, 0.24, 0, -0.12, 0),
    ];
    for (const side of [-1, 1]) {
      // Lower bumper fog-light corner black bezels proud of body-colored bumper
      gParts.push(placed(new THREE.BoxGeometry(0.095, 0.128, 0.24), 2.125, 0.415, side * 0.65));
      // Black B-pillars dividing front & rear doors + rear passenger door handles + slim black side window sills
      gParts.push(
        placed(new THREE.BoxGeometry(0.095, roofY - beltY + 0.01, 0.04), doorRearX - 0.01, (beltY + roofY) * 0.5, side * (halfCabW - 0.022)),
        placed(new THREE.BoxGeometry(0.14, 0.04, 0.032), -0.58, beltY - 0.11, side * (halfHull + 0.012)),
        placed(new THREE.BoxGeometry(2.14, 0.03, 0.03), -0.19, beltY + 0.015, side * (halfCabW + 0.004))
      );
    }
    darkTrimParts.push(...gParts);

    // Signature single horizontal chrome grille bar + stylized chrome diamond crests (front & rear)
    chromeParts.push(
      placed(new THREE.BoxGeometry(0.034, 0.032, 0.92), 2.168, 0.725, 0),
      placed(new THREE.BoxGeometry(0.032, 0.116, 0.116), 2.174, 0.725, 0, Math.PI / 4, 0, 0),
      placed(new THREE.BoxGeometry(0.030, 0.098, 0.098), -2.172, 0.845, 0, Math.PI / 4, 0, 0)
    );

    // Reuse busReverseLightMat for crisp white/clear centers inside the boxy red rear taillights!
    busReverseLightGeo = mergeNormalized(busReverseParts);

    // Rear trunk badges ("RENOL" left, "WOLVERINE" centered under diamond crest — NO Renault / NO Logan!)
    wolverineRearBadgeGeo = mergeNormalized([
      placed(new THREE.PlaneGeometry(1.06, 0.24), -2.174, 0.742, 0, 0, -Math.PI / 2, 0),
    ]);

    // Yellow Colombian private-service license plates (GVK·812 / CALDAS) front & rear
    yellowPlateGeo = mergeNormalized([
      placed(new THREE.BoxGeometry(0.028, 0.145, 0.34), 2.164, 0.545, 0),
      placed(new THREE.BoxGeometry(0.028, 0.145, 0.34), -2.172, 0.495, 0),
    ]);
    wolverinePlateGeo = mergeNormalized([
      placed(new THREE.PlaneGeometry(0.33, 0.14), 2.181, 0.545, 0, 0, Math.PI / 2, 0),
      placed(new THREE.PlaneGeometry(0.33, 0.14), -2.19, 0.495, 0, 0, -Math.PI / 2, 0),
    ]);
  } else if (kind === 'memeo') {
    // Outer beveled body faces: front nose ≈ +2.064..+2.094, rear trunk ≈ -2.094
    const gParts: THREE.BufferGeometry[] = [
      // Compact oval-ish black upper grille + wide slim lower bumper air intake slit (photos 2 & 4)
      placed(new THREE.BoxGeometry(0.085, 0.118, 0.72), 2.062, 0.72, 0),
      placed(new THREE.BoxGeometry(0.09, 0.092, 1.18), 2.068, 0.37, 0),
      // Short centered black roof antenna above windshield (photo 2)
      placed(new THREE.CylinderGeometry(0.009, 0.012, 0.25, 6), 0.24, roofY + 0.13, 0, 0, 0, 0.54),
      // Front windshield wipers resting cleanly at cowl
      placed(new THREE.BoxGeometry(0.028, 0.02, 0.42), 0.91, beltY + 0.02, -0.22, 0, -0.13, 0),
      placed(new THREE.BoxGeometry(0.028, 0.02, 0.40), 0.91, beltY + 0.02, 0.24, 0, -0.13, 0),
    ];
    for (const side of [-1, 1]) {
      // Black B-pillars + rear passenger door handles + slim black window sills
      gParts.push(
        placed(new THREE.BoxGeometry(0.09, roofY - beltY + 0.01, 0.038), doorRearX - 0.01, (beltY + roofY) * 0.5, side * (halfCabW - 0.022)),
        placed(new THREE.BoxGeometry(0.13, 0.038, 0.03), -0.56, beltY - 0.11, side * (halfHull + 0.011)),
        placed(new THREE.BoxGeometry(2.08, 0.028, 0.028), -0.22, beltY + 0.015, side * (halfCabW + 0.004))
      );
    }
    darkTrimParts.push(...gParts);

    // Thin horizontal chrome crossbar across upper black grille
    chromeParts.push(
      placed(new THREE.BoxGeometry(0.032, 0.028, 0.72), 2.10, 0.72, 0)
    );

    // Stylized metallic gold bowtie emblem front & rear (NO Chevrolet / NO Aveo!)
    memeoBowtieGeo = mergeNormalized([
      placed(new THREE.BoxGeometry(0.032, 0.038, 0.13), 2.112, 0.72, 0),
      placed(new THREE.BoxGeometry(0.034, 0.056, 0.048), 2.114, 0.72, 0),
      placed(new THREE.BoxGeometry(0.03, 0.036, 0.12), -2.106, 0.84, 0),
      placed(new THREE.BoxGeometry(0.032, 0.052, 0.044), -2.108, 0.84, 0),
    ]);

    // Reuse amber & reverse light emissive materials for signature front amber bars & rear white reverse bars
    busAmberLightGeo = mergeNormalized(busAmberParts);
    busReverseLightGeo = mergeNormalized(busReverseParts);

    // Rear trunk badges ("MEMEO" left, "CHEVERONI" right — flanking the centered plate & bowtie!)
    memeoRearBadgeGeo = mergeNormalized([
      placed(new THREE.PlaneGeometry(1.06, 0.22), -2.106, 0.77, 0, 0, -Math.PI / 2, 0),
    ]);

    // Yellow Colombian private-service license plates (KRM·405 / CALDAS) front & rear
    yellowPlateGeo = mergeNormalized([
      placed(new THREE.BoxGeometry(0.028, 0.142, 0.33), 2.10, 0.52, 0),
      placed(new THREE.BoxGeometry(0.028, 0.142, 0.33), -2.102, 0.675, 0),
    ]);
    memeoPlateGeo = mergeNormalized([
      placed(new THREE.PlaneGeometry(0.32, 0.136), 2.118, 0.52, 0, 0, Math.PI / 2, 0),
      placed(new THREE.PlaneGeometry(0.32, 0.136), -2.119, 0.675, 0, 0, -Math.PI / 2, 0),
    ]);
  } else if (kind === 'salanto') {
    // Outer beveled body faces: front nose ≈ +1.744..+1.774, rear bumper ≈ -1.754, liftgate ≈ -1.675
    const gParts: THREE.BufferGeometry[] = [
      // "Tiger-nose" black upper grille inside chrome rim + huge bold wide BLACK lower bumper mouth (photos 3 & 4)
      placed(new THREE.BoxGeometry(0.04, 0.088, 0.58), 1.749, 0.692, 0),
      placed(new THREE.BoxGeometry(0.085, 0.245, 0.88), 1.735, 0.435, 0),
      // Rear roof antenna angled backward near rear hatch hinge (photos 1 & 2)
      placed(new THREE.CylinderGeometry(0.008, 0.011, 0.24, 6), -1.12, roofY + 0.12, 0, 0, 0, 0.52),
      // Front windshield wipers resting cleanly at cowl
      placed(new THREE.BoxGeometry(0.026, 0.018, 0.38), 0.90, beltY + 0.02, -0.20, 0, -0.14, 0),
      placed(new THREE.BoxGeometry(0.026, 0.018, 0.36), 0.90, beltY + 0.02, 0.22, 0, -0.14, 0),
    ];
    for (const side of [-1, 1]) {
      // Vertical corner front fog-light black pods + vertical rear bumper lower reflector pods
      gParts.push(
        placed(new THREE.BoxGeometry(0.095, 0.185, 0.155), 1.72, 0.455, side * 0.60),
        placed(new THREE.BoxGeometry(0.08, 0.165, 0.12), -1.725, 0.395, side * 0.64),
        // Black B-pillars aligned flush with doorRearX structural pillar + rear passenger door handles + slim black window sills
        placed(new THREE.BoxGeometry(0.08, roofY - beltY - 0.035, 0.034), doorRearX - 0.02, (beltY + roofY) * 0.5 - 0.015, side * (halfCabW - 0.02)),
        placed(new THREE.BoxGeometry(0.125, 0.036, 0.03), -0.58, beltY - 0.10, side * (halfHull + 0.011)),
        placed(new THREE.BoxGeometry(2.14, 0.026, 0.026), -0.34, beltY + 0.014, side * (halfCabW + 0.004))
      );
    }
    darkTrimParts.push(...gParts);

    // Chrome surround rim around the tiger-nose upper grille
    chromeParts.push(
      placed(new THREE.BoxGeometry(0.05, 0.118, 0.64), 1.738, 0.692, 0)
    );

    // Reuse amber & reverse emissives for top taillight amber tips & rear lower bumper white reverse squares
    busAmberLightGeo = mergeNormalized(busAmberParts);
    busReverseLightGeo = mergeNormalized(busReverseParts);

    // Front centered oval MÍA nose badge proud of tiger-nose grille
    salantoFrontEmblemGeo = mergeNormalized([
      placed(new THREE.PlaneGeometry(0.165, 0.084), 1.773, 0.692, 0, 0, Math.PI / 2, 0),
    ]);

    // Rear liftgate badges mounted ON trunkPivot so they swing up with the hatch! ("SALANTO" left, oval "MÍA" center, "1.2" right)
    salantoRearBadgeGeo = mergeNormalized([
      placed(new THREE.PlaneGeometry(1.00, 0.24), -1.68 - trunkPos[0] - 0.009, 0.75 - trunkPos[1], 0, 0, -Math.PI / 2, 0),
    ]);

    // Yellow Colombian private-service license plates (PLN·628 / CALDAS) front & rear
    yellowPlateGeo = mergeNormalized([
      placed(new THREE.BoxGeometry(0.024, 0.14, 0.32), 1.786, 0.455, 0),
      placed(new THREE.BoxGeometry(0.028, 0.14, 0.32), -1.748, 0.405, 0),
    ]);
    salantoPlateGeo = mergeNormalized([
      placed(new THREE.PlaneGeometry(0.31, 0.134), 1.801, 0.455, 0, 0, Math.PI / 2, 0),
      placed(new THREE.PlaneGeometry(0.31, 0.134), -1.766, 0.405, 0, 0, -Math.PI / 2, 0),
    ]);
  }

  return {
    bodyGeo: mergeNormalized(bodyParts),
    darkTrimGeo: mergeNormalized(darkTrimParts),
    chromeGeo: mergeNormalized(chromeParts),
    interiorGeo,
    seatGeo: mergeNormalized(seatParts),
    frontGlassGeo,
    rearGlassGeo,
    rightGlassGeo,
    leftQuarterGlassGeo,
    brokenFrontGlassGeo,
    brokenRearGlassGeo,
    brokenRightGlassGeo,
    brokenLeftQuarterGlassGeo,
    headlightGeo: mergeNormalized(headlightParts),
    taillightGeo: mergeNormalized(taillightParts),
    doorBodyGeo: mergeNormalized(doorBodyParts),
    doorBodyDamagedGeo: mergeNormalized(doorBodyDamagedParts),
    doorTrimGeo: mergeNormalized(doorTrimParts),
    doorTrimDamagedGeo: mergeNormalized(doorTrimDamagedParts),
    doorGlassGeo,
    brokenDoorGlassGeo,
    doorBandGeo,
    doorBandDamagedGeo,
    doorHingePos,
    rightDoorBodyGeo: mergeNormalized(rightDoorBodyParts),
    rightDoorBodyDamagedGeo: mergeNormalized(rightDoorBodyDamagedParts),
    rightDoorTrimGeo: mergeNormalized(rightDoorTrimParts),
    rightDoorTrimDamagedGeo: mergeNormalized(rightDoorTrimDamagedParts),
    rightDoorBandGeo,
    rightDoorBandDamagedGeo,
    rightDoorPos,
    hoodPos,
    hoodGeo,
    hoodDamagedGeo,
    trunkPos,
    trunkGeo,
    trunkDamagedGeo,
    trunkTrimGeo,
    trunkPlateGeo,
    rearGlassOnTrunk,
    extraTireGeo,
    extraSignGeo,
    extraBandGeo,
    plateGeo,
    yellowPlateGeo,
    policeLimeGeo,
    policeNavyGeo,
    policeUnitDecalGeo,
    policeTailgateDecalGeo,
    policeDoorDecalLeftGeo,
    policeDoorDecalLeftDamagedGeo,
    policeDoorDecalRightGeo,
    policeDoorDecalRightDamagedGeo,
    busSideRightGeo,
    busSideLeftGeo,
    busFrontBannerGeo,
    busFrontNoseGeo,
    busRearDecalGeo,
    busAmberLightGeo,
    busReverseLightGeo,
    busRedAccentGeo,
    busPlateGeo,
    wolverineRearBadgeGeo,
    wolverinePlateGeo,
    memeoRearBadgeGeo,
    memeoPlateGeo,
    memeoBowtieGeo,
    salantoRearBadgeGeo,
    salantoFrontEmblemGeo,
    salantoPlateGeo,
    sirenRedGeo,
    sirenBlueGeo,
    driverSeatPos,
    steeringWheelPos,
    axleX: frontAxleX,
    trackZ,
    wheelRadius,
  };
}

/**
 * Builds crisp procedural CanvasTexture materials for the Colombian Police pickup livery:
 * 2-row navy-blue / neon-lime checkerboard, "POLICÍA" + flag door decal, rear bed unit number,
 * and diagonal red/neon-yellow chevron tailgate graphic.
 */
function createPoliceLiveryMaterials() {
  const mkTex = (w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void, repeatX = false) => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    draw(ctx);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    if (repeatX) {
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
    } else {
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
    }
    return tex;
  };

  // 1. Two-row navy-blue (#163885) & neon-lime (#c2ef19) battenburg checkerboard stripe
  const checkerTex = mkTex(
    64,
    32,
    (ctx) => {
      const navy = '#163885';
      const lime = '#c2ef19';
      ctx.fillStyle = navy;
      ctx.fillRect(0, 0, 32, 16);
      ctx.fillRect(32, 16, 32, 16);
      ctx.fillStyle = lime;
      ctx.fillRect(32, 0, 32, 16);
      ctx.fillRect(0, 16, 32, 16);
    },
    true
  );

  // 2. Colombian flag + bold navy-blue "POLICÍA" door decal on crisp white background
  const doorTex = mkTex(256, 64, (ctx) => {
    ctx.clearRect(0, 0, 256, 64);
    // Colombian tricolor flag bars (yellow 50%, blue 25%, red 25%)
    ctx.fillStyle = '#facc15';
    ctx.fillRect(8, 12, 34, 20);
    ctx.fillStyle = '#1d4ed8';
    ctx.fillRect(8, 32, 34, 10);
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(8, 42, 34, 10);
    // Bold navy-blue "POLICÍA" typography
    ctx.fillStyle = '#163885';
    ctx.font = '900 40px "Arial Black", "Segoe UI", sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText('POLICÍA', 48, 33);
    // Compact circular police emblem badge
    ctx.strokeStyle = '#163885';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(234, 32, 14, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#c2ef19';
    ctx.beginPath();
    ctx.arc(234, 32, 7, 0, Math.PI * 2);
    ctx.fill();
  });

  // 3. Rear pickup tailgate chevron graphic: dark navy header with white "POLICÍA" + bold diagonal red/lime chevrons
  const tailgateTex = mkTex(256, 128, (ctx) => {
    ctx.fillStyle = '#c6f218';
    ctx.fillRect(0, 0, 256, 128);
    // Diagonal upward-pointing red chevron stripes converging at center
    ctx.fillStyle = '#e11d48';
    const bandW = 24;
    for (let offset = -128; offset < 220; offset += bandW * 2) {
      // Left diagonal rising toward center
      ctx.beginPath();
      ctx.moveTo(0, 128 - offset);
      ctx.lineTo(128, 32 - offset * 0.72);
      ctx.lineTo(128, 32 - offset * 0.72 + bandW);
      ctx.lineTo(0, 128 - offset + bandW);
      ctx.closePath();
      ctx.fill();
      // Right diagonal mirrored
      ctx.beginPath();
      ctx.moveTo(256, 128 - offset);
      ctx.lineTo(128, 32 - offset * 0.72);
      ctx.lineTo(128, 32 - offset * 0.72 + bandW);
      ctx.lineTo(256, 128 - offset + bandW);
      ctx.closePath();
      ctx.fill();
    }
    // Dark navy top tailgate band with crisp white "POLICÍA"
    ctx.fillStyle = '#0f2557';
    ctx.fillRect(0, 0, 256, 36);
    ctx.fillStyle = '#f8fafc';
    ctx.font = '900 22px "Arial Black", "Segoe UI", sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText('POLICÍA', 244, 19);
    // Small white "123" emergency badge on left of top band
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 2;
    ctx.strokeRect(10, 9, 36, 18);
    ctx.font = 'bold 12px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('123', 28, 19);
  });

  // 4. Rear bed side patrol unit number ("51-0546")
  const unitTex = mkTex(160, 48, (ctx) => {
    ctx.clearRect(0, 0, 160, 48);
    ctx.fillStyle = '#163885';
    ctx.fillRect(6, 14, 18, 18);
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(10, 18, 4, 4);
    ctx.fillRect(16, 18, 4, 4);
    ctx.fillRect(10, 24, 4, 4);
    ctx.fillStyle = '#163885';
    ctx.font = '900 30px "Arial Narrow", "Segoe UI", sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText('51-0546', 29, 25);
  });

  return {
    policeCheckerMat: new THREE.MeshStandardMaterial({
      map: checkerTex,
      roughness: 0.34,
      metalness: 0.14,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    }),
    policeDoorDecalMat: new THREE.MeshStandardMaterial({
      map: doorTex,
      transparent: true,
      alphaTest: 0.15,
      roughness: 0.32,
      metalness: 0.1,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
    policeTailgateMat: new THREE.MeshStandardMaterial({
      map: tailgateTex,
      roughness: 0.36,
      metalness: 0.12,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
    policeUnitDecalMat: new THREE.MeshStandardMaterial({
      map: unitTex,
      transparent: true,
      alphaTest: 0.15,
      roughness: 0.36,
      metalness: 0.1,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
    policeLimeMat: new THREE.MeshStandardMaterial({
      color: 0xc2ef19,
      roughness: 0.30,
      metalness: 0.18,
    }),
    policeNavyMat: new THREE.MeshStandardMaterial({
      color: 0x163885,
      roughness: 0.28,
      metalness: 0.22,
    }),
    // 5. Police moto diagonal fairing band (Image 1 & 2): navy band + Colombian flag + white "POLICÍA" + shield
    policeMotoShroudMat: new THREE.MeshStandardMaterial({
      map: mkTex(256, 72, (ctx) => {
        ctx.fillStyle = '#0d2042';
        ctx.fillRect(0, 0, 256, 72);
        // Subtle diagonal accent edge
        ctx.fillStyle = '#9ae600';
        ctx.fillRect(0, 0, 256, 6);
        // Colombian tricolor flag bars
        ctx.fillStyle = '#facc15';
        ctx.fillRect(14, 18, 30, 18);
        ctx.fillStyle = '#1d4ed8';
        ctx.fillRect(14, 36, 30, 9);
        ctx.fillStyle = '#dc2626';
        ctx.fillRect(14, 45, 30, 9);
        // Bold white "POLICÍA"
        ctx.fillStyle = '#f8fafc';
        ctx.font = '900 36px "Arial Black", "Segoe UI", sans-serif';
        ctx.textBaseline = 'middle';
        ctx.fillText('POLICÍA', 52, 37);
        // Circular silver crest
        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(232, 37, 14, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = '#9ae600';
        ctx.beginPath();
        ctx.arc(232, 37, 7, 0, Math.PI * 2);
        ctx.fill();
      }),
      roughness: 0.28,
      metalness: 0.16,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
    // 6. Police moto side radiator shroud checkerboard (Image 1 & 2): high-contrast navy & neon lime Battenberg
    policeMotoCheckerPanelMat: new THREE.MeshStandardMaterial({
      map: mkTex(128, 128, (ctx) => {
        const cols = 4;
        const rows = 4;
        const cw = 128 / cols;
        const ch = 128 / rows;
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            ctx.fillStyle = (r + c) % 2 === 0 ? '#0d2042' : '#9ae600';
            ctx.fillRect(c * cw, r * ch, cw, ch);
          }
        }
      }),
      roughness: 0.30,
      metalness: 0.14,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
    // 7. Rear top box (maletero) horizontal 2-row checkerboard wraparound stripe (Image 1 & 2)
    policeMotoTopBoxBandMat: new THREE.MeshStandardMaterial({
      map: mkTex(
        128,
        32,
        (ctx) => {
          const cols = 8;
          const cw = 128 / cols;
          for (let r = 0; r < 2; r++) {
            for (let c = 0; c < cols; c++) {
              ctx.fillStyle = (r + c) % 2 === 0 ? '#0d2042' : '#9ae600';
              ctx.fillRect(c * cw, r * 16, cw, 16);
            }
          }
        },
        true
      ),
      roughness: 0.30,
      metalness: 0.14,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    }),
    // 8. Rear side panel patrol stencil ("17-1-2781", matching Image 1)
    policeMotoUnitMat: new THREE.MeshStandardMaterial({
      map: mkTex(128, 36, (ctx) => {
        ctx.clearRect(0, 0, 128, 36);
        ctx.fillStyle = '#0d2042';
        ctx.font = '900 22px "Arial Narrow", "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('17-1-2781', 64, 18);
      }),
      transparent: true,
      alphaTest: 0.15,
      roughness: 0.35,
      metalness: 0.1,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
  };
}

export const BUS_LIVERY_COPY = {
  brand: 'LA VALERIA',
  companyTop: 'RÁPIDO TRANSPORTES',
  companyBottom: 'Y CÍA S.C.A.',
  city: 'CALDAS',
  bodyBuilder: 'Marcopolo',
  chassisLine: 'HINO',
  engineBadge: 'TURBO INTERCOOLER',
  fleetNumber: '026',
  plateNumber: 'SWX 254',
  plateCity: 'CALDAS',
  routeLines: ['CALDAS', 'MAYORCA', 'SENA', 'U. NACIONAL'],
  fareLabel: '$4.000',
  speedNotice: 'VEL. MÁX. 60',
} as const;

function createBusLiveryMaterials() {
  const mkTex = (
    w: number,
    h: number,
    draw: (ctx: CanvasRenderingContext2D) => void
  ): THREE.CanvasTexture => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d')!;
    draw(ctx);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    return tex;
  };

  const drawColombianWhitePlate = (
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    pw: number,
    ph: number
  ) => {
    const x = cx - pw * 0.5;
    const y = cy - ph * 0.5;
    ctx.save();
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(x, y, pw, ph);
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = Math.max(1.5, ph * 0.08);
    ctx.strokeRect(x + 1, y + 1, pw - 2, ph - 2);
    ctx.fillStyle = '#0f172a';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `900 ${Math.round(ph * 0.44)}px "Arial Narrow", "Segoe UI", sans-serif`;
    ctx.fillText(BUS_LIVERY_COPY.plateNumber, cx, cy - ph * 0.06);
    ctx.font = `800 ${Math.round(ph * 0.22)}px "Arial Narrow", "Segoe UI", sans-serif`;
    ctx.fillText(BUS_LIVERY_COPY.plateCity, cx, cy + ph * 0.31);
    ctx.restore();
  };

  const drawLaValeriaLogo = (
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    scale: number,
    withWhiteBackdrop = false
  ) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(scale, scale);

    if (withWhiteBackdrop) {
      ctx.fillStyle = 'rgba(248, 250, 252, 0.96)';
      ctx.beginPath();
      ctx.roundRect(-108, -32, 224, 62, 10);
      ctx.fill();
    }

    // Small top company line
    ctx.fillStyle = '#1e293b';
    ctx.font = '800 10px "Arial Narrow", "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(BUS_LIVERY_COPY.companyTop, -6, -18);

    // Bold crimson italic LA VALERIA wordmark
    ctx.save();
    ctx.transform(1, 0, -0.18, 1, 0, 0);
    ctx.fillStyle = '#c81e26';
    ctx.font = '900 28px Georgia, "Times New Roman", serif';
    ctx.fillText(BUS_LIVERY_COPY.brand, -6, 3);
    ctx.restore();

    // Small bottom company line
    ctx.fillStyle = '#1e293b';
    ctx.font = '800 10px "Arial Narrow", "Segoe UI", sans-serif';
    ctx.fillText(BUS_LIVERY_COPY.companyBottom, -6, 22);

    // Signature red crescent arc sweeping up the right edge
    ctx.strokeStyle = '#c81e26';
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(62, 2, 27, -0.78, 0.85, false);
    ctx.stroke();

    ctx.restore();
  };

  // Side decal planes span x = [-3.78 .. 2.02] (len = 5.80m), y = [0.40 .. 1.44] (h = 1.04m)
  const buildSideTexture = (isRightSide: boolean) =>
    mkTex(1024, 256, (ctx) => {
      ctx.clearRect(0, 0, 1024, 256);

      const xToPx = (wx: number) =>
        isRightSide ? ((wx - -3.78) / 5.80) * 1024 : ((2.02 - wx) / 5.80) * 1024;
      const yToPx = (wy: number) => ((1.44 - wy) / 1.04) * 256;

      // Subtle body panel seams & lower baggage hatch lines
      ctx.strokeStyle = 'rgba(30, 41, 59, 0.22)';
      ctx.lineWidth = 2;
      for (const sx of [-2.68, -1.25, -0.45, 0.35, 1.15]) {
        const px = xToPx(sx);
        ctx.beginPath();
        ctx.moveTo(px, yToPx(1.42));
        ctx.lineTo(px, yToPx(0.41));
        ctx.stroke();
      }

      // Bold crimson main waist stripe (matches door stripe centerY = 0.805, h = 0.15 -> y = 0.73..0.88)
      const waistTop = yToPx(0.88);
      const waistH = yToPx(0.73) - waistTop;
      ctx.fillStyle = '#d61f26';
      ctx.fillRect(0, waistTop, 1024, waistH);
      // Thin white accent pinstripe inside lower edge of main waist band (photo 2)
      ctx.fillStyle = 'rgba(255,255,255,0.45)';
      ctx.fillRect(0, waistTop + waistH - 3, 1024, 2);

      // Thin lower crimson skirt stripe (matches front corner stripe centerY = 0.485, h = 0.065)
      const skirtTop = yToPx(0.5175);
      const skirtH = yToPx(0.4525) - skirtTop;
      ctx.fillStyle = '#d61f26';
      ctx.fillRect(0, skirtTop, 1024, skirtH);

      // Subtle lower dark rubber trim edge right along bottom skirt
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(0, yToPx(0.42), 1024, yToPx(0.40) - yToPx(0.42));

      // Main LA VALERIA logo centered in the clean white bay between rear wheel arch and front bay
      drawLaValeriaLogo(ctx, xToPx(-0.28), yToPx(1.16), 1.12, false);

      // Small red Marcopolo script badge near the front upper waist (photos 1 & 4)
      ctx.save();
      ctx.fillStyle = '#1e293b';
      ctx.font = 'italic 800 17px Georgia, serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(BUS_LIVERY_COPY.bodyBuilder, xToPx(1.52), yToPx(1.33));
      ctx.restore();

      // HINO / TURBO INTERCOOLER badge stack near front axle bay (photo 2)
      ctx.save();
      const hinoX = xToPx(1.48);
      ctx.fillStyle = '#1e293b';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '900 22px "Arial Black", "Segoe UI", sans-serif';
      ctx.fillText(BUS_LIVERY_COPY.chassisLine, hinoX, yToPx(1.06));
      ctx.fillStyle = '#334155';
      ctx.font = '800 10px "Arial Narrow", "Segoe UI", sans-serif';
      ctx.fillText(BUS_LIVERY_COPY.engineBadge, hinoX, yToPx(0.95));
      ctx.restore();

      // Small Colombian white public-service side plate (SWX 254 / CALDAS — photos 1 & 2)
      drawColombianWhitePlate(ctx, xToPx(-0.55), yToPx(0.60), 92, 42);

      // Small subtle red fleet crest icons along lower white skirt (photo 2)
      for (const cxW of [-1.05, 0.20, 1.38]) {
        const bx = xToPx(cxW);
        const by = yToPx(0.61);
        ctx.fillStyle = '#c81e26';
        ctx.beginPath();
        ctx.moveTo(bx, by - 9);
        ctx.lineTo(bx + 7, by - 4);
        ctx.lineTo(bx + 5, by + 6);
        ctx.lineTo(bx, by + 9);
        ctx.lineTo(bx - 5, by + 6);
        ctx.lineTo(bx - 7, by - 4);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#f8fafc';
        ctx.beginPath();
        ctx.arc(bx, by - 1, 3, 0, Math.PI * 2);
        ctx.fill();
      }

      // On the right (+Z) curbside, cut out the rear folding passenger door bay [-3.60 .. -2.68]
      if (isRightSide) {
        const dLeft = xToPx(-3.60);
        const dRight = xToPx(-2.68);
        ctx.globalCompositeOperation = 'destination-out';
        ctx.fillStyle = '#000';
        ctx.fillRect(Math.min(dLeft, dRight), 0, Math.abs(dRight - dLeft), 256);
        ctx.globalCompositeOperation = 'source-over';
        // Yellow step safety lip beneath the rear folding door (photo 2)
        ctx.fillStyle = '#eab308';
        ctx.fillRect(Math.min(dLeft, dRight), yToPx(0.45), Math.abs(dRight - dLeft), 12);
      }

      // Punch out rear wheel arch transparently (center x = -1.95, halfW = 0.58, arch top y = 1.04)
      const archCx = xToPx(-1.95);
      const archRx = (0.58 / 5.80) * 1024;
      const archTopPx = yToPx(1.04);
      const archBotPx = 256;
      const archSpringY = yToPx(0.62);
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = '#000';
      ctx.beginPath();
      ctx.moveTo(archCx - archRx, archBotPx + 4);
      ctx.lineTo(archCx - archRx, archSpringY);
      ctx.ellipse(archCx, archSpringY, archRx, archSpringY - archTopPx, 0, Math.PI, 0, false);
      ctx.lineTo(archCx + archRx, archBotPx + 4);
      ctx.closePath();
      ctx.fill();
      ctx.globalCompositeOperation = 'source-over';

      // Crisp dark rubber wheel-arch flare lip around the cutout
      ctx.strokeStyle = '#1e293b';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(archCx - archRx, archBotPx);
      ctx.lineTo(archCx - archRx, archSpringY);
      ctx.ellipse(archCx, archSpringY, archRx, archSpringY - archTopPx, 0, Math.PI, 0, false);
      ctx.lineTo(archCx + archRx, archBotPx);
      ctx.stroke();
    });

  return {
    busSideRightMat: new THREE.MeshStandardMaterial({
      map: buildSideTexture(true),
      transparent: true,
      alphaTest: 0.08,
      roughness: 0.28,
      metalness: 0.16,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
    busSideLeftMat: new THREE.MeshStandardMaterial({
      map: buildSideTexture(false),
      transparent: true,
      alphaTest: 0.08,
      roughness: 0.28,
      metalness: 0.16,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
    // Front panoramic windshield overlay: bold red-with-white-outline "CALDAS", route card, fare sticker & bottom LA VALERIA strip
    busFrontBannerMat: new THREE.MeshStandardMaterial({
      map: mkTex(512, 320, (ctx) => {
        ctx.clearRect(0, 0, 512, 320);

        // Top subtle dark tint band behind CALDAS lettering
        ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
        ctx.fillRect(0, 0, 512, 92);

        // Signature bold red-with-white-outline "CALDAS" top windshield banner (photos 1, 2, 3, 4, 6)
        ctx.save();
        ctx.font = 'italic 900 62px "Arial Black", "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineWidth = 10;
        ctx.strokeStyle = '#f8fafc';
        ctx.lineJoin = 'round';
        ctx.strokeText(BUS_LIVERY_COPY.city, 256, 46);
        ctx.fillStyle = '#d61f26';
        ctx.fillText(BUS_LIVERY_COPY.city, 256, 46);
        ctx.restore();

        // Decorative thin silver/cyan curved wave below CALDAS (photo 3)
        ctx.strokeStyle = 'rgba(224, 242, 254, 0.78)';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(54, 80);
        ctx.quadraticCurveTo(256, 68, 458, 80);
        ctx.stroke();

        // Viewer's left (passenger +Z side): classic route card (NO Metro / NO Vamos!)
        const rx = 46;
        const ry = 128;
        ctx.fillStyle = 'rgba(248, 250, 252, 0.94)';
        ctx.beginPath();
        ctx.roundRect(rx, ry, 108, 92, 6);
        ctx.fill();
        ctx.strokeStyle = '#15803d';
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.fillStyle = '#0f172a';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        BUS_LIVERY_COPY.routeLines.forEach((line, idx) => {
          ctx.fillStyle = idx === 0 ? '#dc2626' : idx === 1 ? '#1d4ed8' : '#0f172a';
          ctx.font = `900 ${idx === 0 ? 18 : 14}px "Arial Narrow", "Segoe UI", sans-serif`;
          ctx.fillText(line, rx + 54, ry + 18 + idx * 19);
        });

        // Small orange/amber fare sticker ($4.000) near lower-left corner (photos 3 & 4)
        ctx.fillStyle = '#ea580c';
        ctx.beginPath();
        ctx.roundRect(52, 232, 82, 32, 6);
        ctx.fill();
        ctx.strokeStyle = '#fef08a';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.font = '900 17px "Arial Narrow", "Segoe UI", sans-serif';
        ctx.fillText(BUS_LIVERY_COPY.fareLabel, 93, 248);

        // Lower center dark band with crisp white LA VALERIA windshield lettering (photos 2 & 4)
        ctx.fillStyle = 'rgba(15, 23, 42, 0.80)';
        ctx.beginPath();
        ctx.roundRect(148, 254, 216, 48, 8);
        ctx.fill();
        ctx.fillStyle = '#f8fafc';
        ctx.font = '800 9px "Arial Narrow", "Segoe UI", sans-serif';
        ctx.fillText(BUS_LIVERY_COPY.companyTop, 256, 265);
        ctx.font = 'italic 900 22px Georgia, serif';
        ctx.fillText(BUS_LIVERY_COPY.brand, 256, 282);
        ctx.font = '800 8px "Arial Narrow", "Segoe UI", sans-serif';
        ctx.fillText(BUS_LIVERY_COPY.companyBottom, 256, 295);
      }),
      transparent: true,
      alphaTest: 0.04,
      roughness: 0.14,
      metalness: 0.08,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    }),
    // Front white nose livery: red "026" fleet numbers above headlights, headlight eyebrow swooshes, Marcopolo wordmark
    busFrontNoseMat: new THREE.MeshStandardMaterial({
      map: mkTex(512, 256, (ctx) => {
        ctx.clearRect(0, 0, 512, 256);

        // Swept red headlight eyebrow swooshes flanking the dual-lamp housings (photos 3 & 4)
        ctx.strokeStyle = '#d61f26';
        ctx.lineWidth = 10;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(28, 134);
        ctx.quadraticCurveTo(88, 168, 152, 164);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(484, 134);
        ctx.quadraticCurveTo(424, 168, 360, 164);
        ctx.stroke();

        // Bold italic crimson fleet numbers ("026") on both upper nose corners (photo 3)
        ctx.save();
        ctx.fillStyle = '#c81e26';
        ctx.strokeStyle = '#f8fafc';
        ctx.lineWidth = 3;
        ctx.font = 'italic 900 32px "Arial Black", "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.strokeText(BUS_LIVERY_COPY.fleetNumber, 72, 118);
        ctx.fillText(BUS_LIVERY_COPY.fleetNumber, 72, 118);
        ctx.strokeText(BUS_LIVERY_COPY.fleetNumber, 440, 118);
        ctx.fillText(BUS_LIVERY_COPY.fleetNumber, 440, 118);
        ctx.restore();

        // Centered "Marcopolo" badge right below windshield sill
        ctx.fillStyle = '#0f172a';
        ctx.beginPath();
        ctx.roundRect(210, 22, 92, 22, 4);
        ctx.fill();
        ctx.fillStyle = '#f8fafc';
        ctx.font = 'italic 800 14px Georgia, serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(BUS_LIVERY_COPY.bodyBuilder, 256, 33);

        // Red inner ring around central round emblem
        ctx.strokeStyle = '#c81e26';
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.arc(256, 132, 21, 0, Math.PI * 2);
        ctx.stroke();
      }),
      transparent: true,
      alphaTest: 0.08,
      roughness: 0.28,
      metalness: 0.14,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
    // Rear lower bulkhead decal: NON-METRO La Valeria livery ONLY (NO "Metro", NO "Vamos", NO "Transporte Integrado"!)
    busRearDecalMat: new THREE.MeshStandardMaterial({
      map: mkTex(512, 256, (ctx) => {
        ctx.clearRect(0, 0, 512, 256);

        // Horizontal crimson waist stripe connecting smoothly with side red stripes (height ratio = 0.92m -> y = 0.50..1.42)
        const yToPx = (wy: number) => ((1.42 - wy) / 0.92) * 256;
        ctx.fillStyle = '#d61f26';
        ctx.fillRect(0, yToPx(0.88), 512, yToPx(0.75) - yToPx(0.88));
        ctx.fillStyle = 'rgba(255,255,255,0.45)';
        ctx.fillRect(0, yToPx(0.765), 512, 3);

        // Twin black-outlined oval fleet badges ("026") positioned symmetrically inside taillight pillars (photo 5 structure)
        for (const ox of [104, 408]) {
          ctx.save();
          ctx.fillStyle = '#f8fafc';
          ctx.strokeStyle = '#0f172a';
          ctx.lineWidth = 4;
          ctx.beginPath();
          ctx.ellipse(ox, 44, 38, 19, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#0f172a';
          ctx.font = '900 22px "Arial Black", "Segoe UI", sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(BUS_LIVERY_COPY.fleetNumber, ox, 45);
          ctx.restore();
        }

        // Bold centered LA VALERIA logo (no Metro/Vamos branding!)
        drawLaValeriaLogo(ctx, 256, 108, 1.08, false);

        // Small Colombian flag accent ribbon left + speed notice badge right
        ctx.fillStyle = '#facc15';
        ctx.fillRect(72, 196, 40, 10);
        ctx.fillStyle = '#1d4ed8';
        ctx.fillRect(72, 206, 40, 6);
        ctx.fillStyle = '#dc2626';
        ctx.fillRect(72, 212, 40, 6);

        ctx.fillStyle = '#f8fafc';
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 2;
        ctx.fillRect(368, 194, 72, 24);
        ctx.strokeRect(368, 194, 72, 24);
        ctx.fillStyle = '#0f172a';
        ctx.font = '900 10px "Arial Narrow", "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(BUS_LIVERY_COPY.speedNotice, 404, 206);
      }),
      transparent: true,
      alphaTest: 0.08,
      roughness: 0.28,
      metalness: 0.14,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
    busAmberLightMat: new THREE.MeshStandardMaterial({
      color: 0xfbbf24,
      emissive: 0xf59e0b,
      emissiveIntensity: 1.15,
      roughness: 0.24,
      metalness: 0.08,
    }),
    busReverseLightMat: new THREE.MeshStandardMaterial({
      color: 0xf1f5f9,
      emissive: 0xe2e8f0,
      emissiveIntensity: 0.28,
      roughness: 0.18,
      metalness: 0.22,
    }),
    busRedAccentMat: new THREE.MeshStandardMaterial({
      color: 0xd61f26,
      emissive: 0x7f1d1d,
      emissiveIntensity: 0.22,
      roughness: 0.26,
      metalness: 0.18,
    }),
    busPlateMat: new THREE.MeshStandardMaterial({
      map: mkTex(256, 128, (ctx) => {
        drawColombianWhitePlate(ctx, 128, 64, 250, 122);
      }),
      roughness: 0.42,
      metalness: 0.10,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    }),
  };
}

export const WOLVERINE_BADGE_COPY = {
  brand: 'RENOL',
  model: 'WOLVERINE',
  plateNumber: 'GVK·812',
  plateCity: 'CALDAS',
} as const;

function createWolverineLiveryMaterials() {
  const mkTex = (
    w: number,
    h: number,
    draw: (ctx: CanvasRenderingContext2D) => void
  ): THREE.CanvasTexture => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d')!;
    draw(ctx);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    return tex;
  };

  return {
    wolverineRearBadgeMat: new THREE.MeshStandardMaterial({
      map: mkTex(512, 128, (ctx) => {
        ctx.clearRect(0, 0, 512, 128);
        ctx.textBaseline = 'middle';
        ctx.lineJoin = 'round';
        ctx.miterLimit = 2;
        // Crisp chrome-bright dark-outlined lettering so it reads clearly on all 6 colors (including blanco, plata & negro!)
        ctx.font = '900 28px "Arial Narrow", "Segoe UI", sans-serif';
        ctx.textAlign = 'left';
        ctx.lineWidth = 6;
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.85)';
        ctx.strokeText(WOLVERINE_BADGE_COPY.brand, 22, 82);
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(WOLVERINE_BADGE_COPY.brand, 22, 82);

        ctx.font = '900 32px "Arial Narrow", "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        ctx.strokeText(WOLVERINE_BADGE_COPY.model, 256, 66);
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(WOLVERINE_BADGE_COPY.model, 256, 66);
      }),
      transparent: true,
      alphaTest: 0.05,
      roughness: 0.28,
      metalness: 0.26,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    }),
    wolverinePlateMat: new THREE.MeshStandardMaterial({
      map: mkTex(256, 128, (ctx) => {
        ctx.fillStyle = '#facc15';
        ctx.fillRect(0, 0, 256, 128);
        ctx.strokeStyle = '#111827';
        ctx.lineWidth = 8;
        ctx.strokeRect(6, 6, 244, 116);
        ctx.fillStyle = '#111827';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '900 54px "Arial Narrow", "Segoe UI", sans-serif';
        ctx.fillText(WOLVERINE_BADGE_COPY.plateNumber, 128, 56);
        ctx.font = '800 26px "Arial Narrow", "Segoe UI", sans-serif';
        ctx.fillText(WOLVERINE_BADGE_COPY.plateCity, 128, 102);
      }),
      roughness: 0.40,
      metalness: 0.12,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    }),
  };
}

export const MEMEO_BADGE_COPY = {
  brand: 'CHEVERONI',
  model: 'MEMEO',
  plateNumber: 'KRM·405',
  plateCity: 'CALDAS',
} as const;

function createMemeoLiveryMaterials() {
  const mkTex = (
    w: number,
    h: number,
    draw: (ctx: CanvasRenderingContext2D) => void
  ): THREE.CanvasTexture => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d')!;
    draw(ctx);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    return tex;
  };

  return {
    memeoRearBadgeMat: new THREE.MeshStandardMaterial({
      map: mkTex(512, 128, (ctx) => {
        ctx.clearRect(0, 0, 512, 128);
        ctx.textBaseline = 'middle';
        ctx.lineJoin = 'round';
        ctx.miterLimit = 2;
        ctx.lineWidth = 6;
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.86)';

        // Left: MEMEO (where model name sits on reference rear photo)
        ctx.font = '900 30px "Arial Narrow", "Segoe UI", sans-serif';
        ctx.textAlign = 'left';
        ctx.strokeText(MEMEO_BADGE_COPY.model, 16, 62);
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(MEMEO_BADGE_COPY.model, 16, 62);

        // Right: CHEVERONI (matching clean parody branding with zero real trademarks)
        ctx.font = '900 24px "Arial Narrow", "Segoe UI", sans-serif';
        ctx.textAlign = 'right';
        ctx.strokeText(MEMEO_BADGE_COPY.brand, 496, 62);
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(MEMEO_BADGE_COPY.brand, 496, 62);
      }),
      transparent: true,
      alphaTest: 0.05,
      roughness: 0.28,
      metalness: 0.26,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    }),
    memeoPlateMat: new THREE.MeshStandardMaterial({
      map: mkTex(256, 128, (ctx) => {
        ctx.fillStyle = '#facc15';
        ctx.fillRect(0, 0, 256, 128);
        ctx.strokeStyle = '#111827';
        ctx.lineWidth = 8;
        ctx.strokeRect(6, 6, 244, 116);
        ctx.fillStyle = '#111827';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '900 54px "Arial Narrow", "Segoe UI", sans-serif';
        ctx.fillText(MEMEO_BADGE_COPY.plateNumber, 128, 56);
        ctx.font = '800 26px "Arial Narrow", "Segoe UI", sans-serif';
        ctx.fillText(MEMEO_BADGE_COPY.plateCity, 128, 102);
      }),
      roughness: 0.40,
      metalness: 0.12,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    }),
    memeoGoldMat: new THREE.MeshStandardMaterial({
      color: 0xeab308,
      roughness: 0.28,
      metalness: 0.42,
    }),
  };
}

export const SALANTO_BADGE_COPY = {
  brand: 'MÍA',
  model: 'SALANTO',
  trim: '1.2',
  plateNumber: 'PLN·628',
  plateCity: 'CALDAS',
} as const;

function createSalantoLiveryMaterials() {
  const mkTex = (
    w: number,
    h: number,
    draw: (ctx: CanvasRenderingContext2D) => void
  ): THREE.CanvasTexture => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d')!;
    draw(ctx);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    return tex;
  };

  const drawOvalBadge = (ctx: CanvasRenderingContext2D, cx: number, cy: number, rx: number, ry: number, fontSize: number) => {
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#0f172a';
    ctx.fill();
    ctx.lineWidth = Math.max(4, Math.round(ry * 0.22));
    ctx.strokeStyle = '#e2e8f0';
    ctx.stroke();
    ctx.fillStyle = '#f8fafc';
    ctx.font = `900 ${fontSize}px "Arial Narrow", "Segoe UI", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(SALANTO_BADGE_COPY.brand, cx, cy + 1);
    ctx.restore();
  };

  return {
    salantoFrontEmblemMat: new THREE.MeshStandardMaterial({
      map: mkTex(256, 128, (ctx) => {
        ctx.clearRect(0, 0, 256, 128);
        drawOvalBadge(ctx, 128, 64, 108, 48, 54);
      }),
      transparent: true,
      alphaTest: 0.08,
      roughness: 0.28,
      metalness: 0.30,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    }),
    salantoRearBadgeMat: new THREE.MeshStandardMaterial({
      map: mkTex(512, 128, (ctx) => {
        ctx.clearRect(0, 0, 512, 128);
        ctx.textBaseline = 'middle';
        ctx.lineJoin = 'round';
        ctx.miterLimit = 2;
        ctx.lineWidth = 6;
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.86)';

        // Center oval MÍA badge (matching oval hatch emblem position)
        drawOvalBadge(ctx, 256, 48, 54, 24, 26);

        // Left: SALANTO
        ctx.font = '900 30px "Arial Narrow", "Segoe UI", sans-serif';
        ctx.textAlign = 'left';
        ctx.strokeText(SALANTO_BADGE_COPY.model, 18, 66);
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(SALANTO_BADGE_COPY.model, 18, 66);

        // Right: 1.2 trim badge (no real trademarks!)
        ctx.font = '900 28px "Arial Narrow", "Segoe UI", sans-serif';
        ctx.textAlign = 'right';
        ctx.strokeText(SALANTO_BADGE_COPY.trim, 492, 66);
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(SALANTO_BADGE_COPY.trim, 492, 66);
      }),
      transparent: true,
      alphaTest: 0.05,
      roughness: 0.28,
      metalness: 0.26,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    }),
    salantoPlateMat: new THREE.MeshStandardMaterial({
      map: mkTex(256, 128, (ctx) => {
        ctx.fillStyle = '#facc15';
        ctx.fillRect(0, 0, 256, 128);
        ctx.strokeStyle = '#111827';
        ctx.lineWidth = 8;
        ctx.strokeRect(6, 6, 244, 116);
        ctx.fillStyle = '#111827';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '900 54px "Arial Narrow", "Segoe UI", sans-serif';
        ctx.fillText(SALANTO_BADGE_COPY.plateNumber, 128, 56);
        ctx.font = '800 26px "Arial Narrow", "Segoe UI", sans-serif';
        ctx.fillText(SALANTO_BADGE_COPY.plateCity, 128, 102);
      }),
      roughness: 0.40,
      metalness: 0.12,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    }),
  };
}

function getSharedAssets(): SharedAssets {
  if (cachedAssets) return cachedAssets;

  const shCanvas = document.createElement('canvas');
  shCanvas.width = 128;
  shCanvas.height = 128;
  const ctx = shCanvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 64, 10, 64, 64, 60);
  grad.addColorStop(0, 'rgba(5, 8, 14, 0.72)');
  grad.addColorStop(0.6, 'rgba(5, 8, 14, 0.34)');
  grad.addColorStop(1, 'rgba(5, 8, 14, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const shadowTex = new THREE.CanvasTexture(shCanvas);
  shadowTex.colorSpace = THREE.SRGBColorSpace;

  const shadowGeo = new THREE.PlaneGeometry(1, 1);
  shadowGeo.rotateX(-Math.PI / 2);

  const shadowMat = new THREE.MeshBasicMaterial({
    map: shadowTex,
    transparent: true,
    depthWrite: false,
    opacity: 0.78,
  });

  const tireGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.25, 16);
  tireGeo.rotateX(Math.PI / 2);

  // Merge hub rim + 3 visible spinning spokes into 1 single geometry (saves 12 draw calls per car!)
  const rimCore = new THREE.CylinderGeometry(0.21, 0.21, 0.27, 10);
  rimCore.rotateX(Math.PI / 2);
  const rimGeo = mergeNormalized([
    rimCore,
    placed(new THREE.BoxGeometry(0.36, 0.044, 0.285), 0, 0, 0, 0, 0, 0),
    placed(new THREE.BoxGeometry(0.36, 0.044, 0.285), 0, 0, 0, 0, 0, Math.PI / 3),
    placed(new THREE.BoxGeometry(0.36, 0.044, 0.285), 0, 0, 0, 0, 0, (2 * Math.PI) / 3),
  ]);

  const motoTireGeo = new THREE.CylinderGeometry(0.32, 0.32, 0.14, 14);
  motoTireGeo.rotateX(Math.PI / 2);
  const motoRimCore = new THREE.CylinderGeometry(0.19, 0.19, 0.16, 10);
  motoRimCore.rotateX(Math.PI / 2);
  const motoRimGeo = mergeNormalized([
    motoRimCore,
    placed(new THREE.BoxGeometry(0.32, 0.036, 0.175), 0, 0, 0, 0, 0, 0),
    placed(new THREE.BoxGeometry(0.32, 0.036, 0.175), 0, 0, 0, 0, 0, Math.PI / 3),
    placed(new THREE.BoxGeometry(0.32, 0.036, 0.175), 0, 0, 0, 0, 0, (2 * Math.PI) / 3),
  ]);

  const swRimGeo = new THREE.TorusGeometry(0.15, 0.024, 6, 14);
  swRimGeo.rotateY(Math.PI / 2);
  swRimGeo.rotateZ(-0.35);
  const swSpokeGeo = new THREE.BoxGeometry(0.03, 0.03, 0.28);
  const strutGeo = new THREE.CylinderGeometry(0.042, 0.048, 0.34, 6);

  cachedAssets = {
    shadowTex,
    shadowGeo,
    shadowMat,
    tireGeo,
    rimGeo,
    motoTireGeo,
    motoRimGeo,
    swRimGeo,
    swSpokeGeo,
    strutGeo,
    tireMat: new THREE.MeshStandardMaterial({ color: 0x18181b, roughness: 0.88, metalness: 0.05 }),
    rimMat: new THREE.MeshStandardMaterial({ color: 0xd4d4d8, roughness: 0.20, metalness: 0.84, envMapIntensity: 1.25 }),
    chromeMat: new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.16, metalness: 0.90, envMapIntensity: 1.35 }),
    darkTrimMat: new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.78, metalness: 0.14 }),
    interiorMat: new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.92, metalness: 0.04 }),
    seatMat: new THREE.MeshStandardMaterial({ color: 0x27272a, roughness: 0.85, metalness: 0.05 }),
    brokenGlassMat: new THREE.MeshStandardMaterial({
      color: 0xe0f2fe,
      emissive: 0x1e293b,
      emissiveIntensity: 0.15,
      roughness: 0.2,
      metalness: 0.4,
      transparent: true,
      opacity: 0.74,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
    taillightMat: new THREE.MeshStandardMaterial({
      color: 0xef4444,
      emissive: 0xdc2626,
      emissiveIntensity: 1.4,
      roughness: 0.25,
    }),
    taxiSignMat: new THREE.MeshStandardMaterial({
      color: 0xfef08a,
      emissive: 0xfacc15,
      emissiveIntensity: 0.75,
      roughness: 0.2,
    }),
    plateMat: new THREE.MeshStandardMaterial({
      color: 0xf1f5f9,
      roughness: 0.52,
      metalness: 0.08,
    }),
    yellowPlateMat: new THREE.MeshStandardMaterial({
      color: 0xfacc15,
      roughness: 0.45,
      metalness: 0.12,
    }),
    ...createPoliceLiveryMaterials(),
    ...createBusLiveryMaterials(),
    ...createWolverineLiveryMaterials(),
    ...createMemeoLiveryMaterials(),
    ...createSalantoLiveryMaterials(),
    accentMats: new Map(),
    motoTemplate: buildMotoTemplate(),
    carTemplates: new Map(),
    carLod1Bodies: new Map(),
    carLod1Trims: new Map(),
    carLod2Boxes: new Map(),
    motoLod1Body: mergeNormalized([placed(new THREE.BoxGeometry(1.75, 0.55, 0.52), 0, 0.62, 0)]),
    motoLod1Trim: mergeNormalized([
      placed(new THREE.CylinderGeometry(0.3, 0.3, 0.16, 8), -0.68, 0.3, 0, Math.PI / 2, 0, 0),
      placed(new THREE.CylinderGeometry(0.3, 0.3, 0.16, 8), 0.7, 0.3, 0, Math.PI / 2, 0, 0),
    ]),
    motoLod2Box: mergeNormalized([placed(new THREE.BoxGeometry(1.85, 0.78, 0.56), 0, 0.54, 0)]),
    pistolMetalGeo: mergeNormalized([
      placed(new THREE.BoxGeometry(0.072, 0.28, 0.056), 0.025, -0.1, 0),
      placed(new THREE.BoxGeometry(0.03, 0.06, 0.032), 0.024, -0.25, 0),
    ]),
    pistolGripGeo: new THREE.BoxGeometry(0.115, 0.068, 0.05),
    pistolFlashGeo: new THREE.OctahedronGeometry(0.095, 0),
    pistolGunMat: new THREE.MeshStandardMaterial({
      color: 0x1e242c,
      roughness: 0.35,
      metalness: 0.72,
    }),
    pistolGripMat: new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.78,
      metalness: 0.15,
    }),
    pistolFlashMat: new THREE.MeshBasicMaterial({
      color: 0xfef08a,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    }),
    molotovBodyGeo: mergeNormalized([
      placed(new THREE.CylinderGeometry(0.048, 0.052, 0.19, 8), 0, 0.02, 0),
      placed(new THREE.CylinderGeometry(0.02, 0.042, 0.09, 8), 0, 0.15, 0),
    ]),
    molotovClothGeo: new THREE.BoxGeometry(0.032, 0.078, 0.032),
    molotovFlameGeo: (() => {
      const g = new THREE.ConeGeometry(0.045, 0.145, 6);
      g.translate(0, 0.07, 0);
      return g;
    })(),
    molotovGlassMat: new THREE.MeshStandardMaterial({
      color: 0x65a30d,
      roughness: 0.18,
      metalness: 0.12,
      emissive: 0x451a03,
      emissiveIntensity: 0.3,
    }),
    molotovClothMat: new THREE.MeshBasicMaterial({ color: 0xfef3c7 }),
    molotovFlameMat: new THREE.MeshBasicMaterial({
      color: 0xffa726,
      transparent: true,
      opacity: 0.96,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
    grenadeBodyGeo: mergeNormalized([
      placed(new THREE.SphereGeometry(0.068, 10, 8), 0, 0, 0),
      placed(new THREE.CylinderGeometry(0.064, 0.058, 0.07, 10), 0, 0, 0),
      placed(new THREE.CylinderGeometry(0.032, 0.044, 0.032, 8), 0, 0.072, 0),
    ]),
    grenadeFuseGeo: mergeNormalized([
      placed(new THREE.CylinderGeometry(0.022, 0.024, 0.042, 8), 0, 0.1, 0),
      placed(new THREE.BoxGeometry(0.022, 0.088, 0.014), 0.038, 0.062, 0),
      placed(new THREE.TorusGeometry(0.022, 0.005, 6, 12), -0.028, 0.108, 0),
    ]),
    grenadeOliveMat: new THREE.MeshStandardMaterial({
      color: 0x4d6b2b,
      roughness: 0.62,
      metalness: 0.25,
    }),
    grenadeMetalMat: new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.34,
      metalness: 0.78,
    }),
  };

  return cachedAssets;
}

function getCachedAccentMat(assets: SharedAssets, color: string, roughness: number): THREE.MeshStandardMaterial {
  const key = `${color}_${roughness}`;
  let mat = assets.accentMats.get(key);
  if (!mat) {
    mat = new THREE.MeshStandardMaterial({ color, roughness });
    assets.accentMats.set(key, mat);
  }
  return mat;
}

export function getSharedAccentMaterial(color: string, roughness: number): THREE.MeshStandardMaterial {
  return getCachedAccentMat(getSharedAssets(), color, roughness);
}

export function getSharedHairMaterial(color: string): THREE.MeshStandardMaterial {
  return getSharedCharacterHairMat(color);
}

function makeWheelAssembly(
  assets: SharedAssets,
  isMoto: boolean,
  isSoftwareGl: boolean,
  shadowCasts: THREE.Object3D[],
  scale = 1
): THREE.Group {
  const wheelGroup = new THREE.Group();
  const tire = new THREE.Mesh(isMoto ? assets.motoTireGeo : assets.tireGeo, assets.tireMat);
  const rim = new THREE.Mesh(isMoto ? assets.motoRimGeo : assets.rimGeo, assets.rimMat);
  tire.castShadow = !isSoftwareGl;
  freezeStaticObject(tire);
  freezeStaticObject(rim);
  shadowCasts.push(tire);
  wheelGroup.add(tire, rim);
  if (scale !== 1) wheelGroup.scale.setScalar(scale);
  return wheelGroup;
}

function makeNpcDriverSilhouette(_assets: SharedAssets, isPolice: boolean): THREE.Group {
  return buildRemodeledDriverSilhouette(isPolice);
}

export function createVehicleGroup(v: Vehicle, isSoftwareGl: boolean): VehicleRig {
  const assets = getSharedAssets();
  const spec = getVehicleChassisSpec(v.kind);
  const root = new THREE.Group();
  root.scale.setScalar(ENTITY_SCALE);
  const chassisPivot = new THREE.Group();
  const wheelsGroup = new THREE.Group();
  root.add(chassisPivot, wheelsGroup);

  const lod0Group = new THREE.Group();
  const lod1Group = new THREE.Group();
  lod1Group.visible = false;
  chassisPivot.add(lod0Group, lod1Group);

  const driverSeatAnchor = new THREE.Group();
  lod0Group.add(driverSeatAnchor);

  const npcDriverSilhouette =
    v.kind === 'police_moto'
      ? buildRemodeledPoliceMotoRiderSilhouette(false)
      : makeNpcDriverSilhouette(assets, isPoliceKind(v.kind));
  driverSeatAnchor.add(npcDriverSilhouette);

  let passengerSeatAnchor: THREE.Group | null = null;
  let npcPassengerSilhouette: THREE.Group | null = null;
  if (isPoliceKind(v.kind)) {
    passengerSeatAnchor = new THREE.Group();
    lod0Group.add(passengerSeatAnchor);
    npcPassengerSilhouette =
      v.kind === 'police_moto'
        ? buildRemodeledPoliceMotoRiderSilhouette(true)
        : makeNpcDriverSilhouette(assets, true);
    passengerSeatAnchor.add(npcPassengerSilhouette);
  }

  const baseColor = new THREE.Color(
    v.kind === 'police' || v.kind === 'bus' ? '#f8fafc' : v.kind === 'police_moto' ? '#9ae600' : v.color
  );
  const bodyMat = new THREE.MeshStandardMaterial({
    color: baseColor,
    roughness: v.kind === 'bus' ? 0.23 : 0.21,
    metalness: v.kind === 'bus' ? 0.34 : 0.44,
    envMapIntensity: v.kind === 'bus' ? 1.12 : 1.18,
  });
  const mirrorGlossUniform = { value: getVehicleMirrorGloss(v.kind) };
  bodyMat.userData.mirrorGlossUniform = mirrorGlossUniform;
  const sharedMirror = getSharedCarBodyMirrorUniforms();
  bodyMat.customProgramCacheKey = () => 'caldas-vehicle-body-ao-v9';
  bodyMat.onBeforeCompile = (shader) => {
    shader.uniforms.tCarMirror = sharedMirror.tCarMirror;
    shader.uniforms.uCarMirrorViewProj = sharedMirror.uCarMirrorViewProj;
    shader.uniforms.uCarMirrorStrength = sharedMirror.uCarMirrorStrength;
    shader.uniforms.uCarMirrorTexel = sharedMirror.uCarMirrorTexel;
    shader.uniforms.uCarMirrorNight = sharedMirror.uCarMirrorNight;
    shader.uniforms.uCarMirrorWetness = sharedMirror.uCarMirrorWetness;
    shader.uniforms.uCarMirrorClearness = sharedMirror.uCarMirrorClearness;
    shader.uniforms.uCarMirrorSkyTop = sharedMirror.uCarMirrorSkyTop;
    shader.uniforms.uCarMirrorSkyHorizon = sharedMirror.uCarMirrorSkyHorizon;
    shader.uniforms.uCarMirrorSunDir = sharedMirror.uCarMirrorSunDir;
    shader.uniforms.uCarMirrorSunColor = sharedMirror.uCarMirrorSunColor;
    shader.uniforms.uCarMirrorSunGlow = sharedMirror.uCarMirrorSunGlow;
    shader.uniforms.uCarMirrorSolarPresence = sharedMirror.uCarMirrorSolarPresence;
    shader.uniforms.uCarMirrorGloss = mirrorGlossUniform;

    shader.vertexShader =
      'varying float vCaldasBodyY;\n' +
      'varying vec3 vCaldasBodyWorldPos;\n' +
      'varying vec3 vCaldasBodyWorldNormal;\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vCaldasBodyY = position.y;
        vCaldasBodyWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vCaldasBodyWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`
      );
    shader.fragmentShader =
      'varying float vCaldasBodyY;\n' +
      'varying vec3 vCaldasBodyWorldPos;\n' +
      'varying vec3 vCaldasBodyWorldNormal;\n' +
      'uniform sampler2D tCarMirror;\n' +
      'uniform mat4 uCarMirrorViewProj;\n' +
      'uniform float uCarMirrorStrength;\n' +
      'uniform vec2 uCarMirrorTexel;\n' +
      'uniform float uCarMirrorNight;\n' +
      'uniform float uCarMirrorWetness;\n' +
      'uniform float uCarMirrorClearness;\n' +
      'uniform vec3 uCarMirrorSkyTop;\n' +
      'uniform vec3 uCarMirrorSkyHorizon;\n' +
      'uniform vec3 uCarMirrorSunDir;\n' +
      'uniform vec3 uCarMirrorSunColor;\n' +
      'uniform float uCarMirrorSunGlow;\n' +
      'uniform float uCarMirrorSolarPresence;\n' +
      'uniform float uCarMirrorGloss;\n' +
      shader.fragmentShader.replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        {
          vec3 cmN = normalize(vCaldasBodyWorldNormal);
          float rockerT = max(smoothstep(0.18, 0.88, vCaldasBodyY), smoothstep(0.35, 0.85, cmN.y));
          float rockerAo = mix(0.74, 1.03, rockerT);
          reflectedLight.indirectDiffuse *= rockerAo;
          reflectedLight.indirectSpecular *= mix(0.68, 1.06, rockerT);

          if (uCarMirrorStrength > 0.005 && uCarMirrorGloss > 0.01) {
            vec3 cmToCam = cameraPosition - vCaldasBodyWorldPos;
            float cmDistSq = dot(cmToCam, cmToCam);
            float cmSkyUpMask = smoothstep(0.12, 0.84, cmN.y);
            float cmSkySideBand = smoothstep(0.58, 1.48, vCaldasBodyY) * smoothstep(-0.12, 0.14, cmN.y) * 0.44;
            float cmSkyPanelMask = max(cmSkyUpMask, cmSkySideBand);
            float cmEnvSideMask = max(
              smoothstep(0.12, 0.78, cmN.y),
              smoothstep(0.38, 0.72, vCaldasBodyY) * smoothstep(-0.22, 0.04, cmN.y)
            );
            if (cmDistSq < 8100.0 && cmEnvSideMask > 0.002) {
              vec3 cmV = cmToCam * inversesqrt(max(cmDistSq, 1e-4));
              float cmNdotV = clamp(dot(cmN, cmV), 0.0, 1.0);
              vec3 cmR = reflect(-cmV, cmN);

              // Gentle oblique weight keeps broadside doors visibly reflective (0.72) while
              // boosting grazing angles to 1.0 — never kills environment mirroring on parked/side cars
              float cmForwardAlign = 1.0 - 2.0 * cmNdotV * cmNdotV;
              float cmRayAngleBoost = 0.72 + 0.28 * smoothstep(-0.35, 0.45, cmForwardAlign);

              // Lift reflected probes above the player/sidewalk so vertical doors sample glowing
              // building facades and streetlamps rather than the dark road or player torso
              vec3 cmProbeDir = normalize(vec3(cmR.x, max(cmR.y, -0.02) + 0.22 * (1.0 - cmSkyUpMask), cmR.z));
              float cmAboveGroundRay = smoothstep(-0.38, -0.06, cmProbeDir.y);
              float cmRayGate = cmRayAngleBoost * cmAboveGroundRay;

              // Current fragment screen UV in previous mirror frame for compact self-exclusion
              vec4 cmSelfClip = uCarMirrorViewProj * vec4(vCaldasBodyWorldPos, 1.0);
              vec2 cmSelfUv = (cmSelfClip.xy / max(cmSelfClip.w, 1e-4)) * 0.5 + 0.5;

              vec4 cmClip1 = uCarMirrorViewProj * vec4(vCaldasBodyWorldPos + cmProbeDir * 10.5, 1.0);
              vec4 cmClip2 = uCarMirrorViewProj * vec4(vCaldasBodyWorldPos + cmProbeDir * 24.0, 1.0);

              vec3 cmAccum = vec3(0.0);
              float cmWeight = 0.0;

              if (cmClip1.w > 0.5) {
                vec2 rawUv1 = (cmClip1.xy / cmClip1.w) * 0.5 + 0.5;
                // Subtle horizontal panel-curvature stretch keeps reflections organic & low-res
                vec2 uv1 = (rawUv1 - cmSelfUv) * vec2(1.20, 1.05) + cmSelfUv;
                float edge1 = smoothstep(0.01, 0.11, uv1.x) * smoothstep(0.99, 0.89, uv1.x)
                            * smoothstep(0.01, 0.12, uv1.y) * smoothstep(0.99, 0.88, uv1.y);
                float sep1 = smoothstep(0.02, 0.075, length(rawUv1 - cmSelfUv));
                float w1 = edge1 * sep1 * cmRayGate * 0.60;
                if (w1 > 0.005) {
                  cmAccum += texture2D(tCarMirror, uv1).rgb * w1;
                  cmWeight += w1;
                }
              }

              if (cmClip2.w > 0.5) {
                vec2 rawUv2 = (cmClip2.xy / cmClip2.w) * 0.5 + 0.5;
                vec2 uv2 = (rawUv2 - cmSelfUv) * vec2(1.16, 1.04) + cmSelfUv;
                float edge2 = smoothstep(0.01, 0.11, uv2.x) * smoothstep(0.99, 0.89, uv2.x)
                            * smoothstep(0.01, 0.12, uv2.y) * smoothstep(0.99, 0.88, uv2.y);
                float sep2 = smoothstep(0.03, 0.09, length(rawUv2 - cmSelfUv));
                float w2 = edge2 * sep2 * cmRayGate * 0.40;
                if (w2 > 0.005) {
                  cmAccum += texture2D(tCarMirror, uv2).rgb * w2;
                  cmWeight += w2;
                }
              }

              float cmNight = clamp(uCarMirrorNight, 0.0, 1.0);
              float cmNightBoost = smoothstep(0.15, 0.92, cmNight);
              float cmWet = clamp(uCarMirrorWetness, 0.0, 1.0);
              float cmClear = clamp(uCarMirrorClearness, 0.0, 1.0);
              float cmPresence = clamp(uCarMirrorSolarPresence, 0.0, 1.0);
              float cmDay = smoothstep(0.80, 1.0, cmPresence);
              float cmDayClear = cmPresence * cmClear;

              vec3 cmSunD = normalize(uCarMirrorSunDir + vec3(0.0, 1e-5, 0.0));
              float cmSunElev = clamp(cmSunD.y, 0.0, 1.0);
              float cmSunHeight = cmSunElev > 0.0005 ? pow(cmSunElev, 0.72) : 0.0;
              float cmEnvObjBoost = cmClear * cmSunHeight * min(1.0, max(1.0 - cmNight, 0.0) * 1.15);
              float cmSunAlign = smoothstep(-0.2, 0.9, dot(cmN, cmSunD));
              float cmEnvObjVis = cmEnvObjBoost * (0.82 + 0.18 * cmSunAlign);

              // Skybox stays active 24/7 while soft blurred environment-object reflections shine clearly day & night
              float cmRawSkyW = min(1.0, 0.52 + cmPresence * 0.16 + cmClear * 0.08);
              float cmNightScreenBoost = cmNight * 0.78;
              float cmRawScreenW = max(0.28, 1.0 - cmRawSkyW) + cmEnvObjVis * 1.15 + cmNightScreenBoost;
              float cmTotalW = cmRawSkyW + cmRawScreenW;
              float cmSkyWeight = cmRawSkyW / cmTotalW;
              float cmScreenWeight = cmRawScreenW / cmTotalW;

              // Analytical live skybox reflection (zenith/horizon gradient + Mie haze + sun halo/glint)
              float cmSkyH = max(cmR.y, 0.0);
              float cmSkyT = cmSkyH > 0.0005 ? pow(cmSkyH, 0.52) : 0.0;
              vec3 cmSkyBase = mix(uCarMirrorSkyHorizon, uCarMirrorSkyTop, cmSkyT);
              float cmBelowFade = smoothstep(-0.55, 0.04, cmR.y);
              vec3 cmSkyCol = mix(
                uCarMirrorSkyHorizon * 0.46 + uCarMirrorSkyTop * 0.06,
                cmSkyBase,
                cmBelowFade
              );
              if (uCarMirrorSunGlow > 0.01) {
                float cmMu = max(dot(cmR, cmSunD), 0.0);
                float cmHorizRaw = max(1.0 - clamp(cmSkyH, 0.0, 1.0), 0.0);
                float cmHorizBand = cmHorizRaw > 0.0005 ? pow(cmHorizRaw, 3.1) : 0.0;
                float cmMie = (cmMu > 0.0005 ? pow(cmMu, 2.8) : 0.0) * 0.24 * cmHorizBand;
                float cmHalo = cmMu > 0.0005
                  ? (pow(cmMu, 10.0) * 0.34 + pow(cmMu, 64.0) * 0.58)
                  : 0.0;
                float cmSpec = smoothstep(0.992, 0.9985, cmMu) * 0.95;
                cmSkyCol += uCarMirrorSunColor * (cmMie + cmHalo + cmSpec) * uCarMirrorSunGlow;
              }
              cmSkyCol = min(cmSkyCol * (0.94 + cmDay * 0.16 + cmClear * 0.14 + (1.0 - cmPresence) * 0.20), vec3(1.50 + cmDay * 0.24));

              float cmHasScreen = step(0.01, cmWeight);
              float cmSkyW = cmSkyWeight * cmSkyPanelMask;
              float cmScrW = cmScreenWeight * cmEnvSideMask * cmWeight * cmHasScreen;
              float cmEffTotal = cmSkyW + cmScrW;
              if (cmEffTotal > 0.01) {
                vec3 cmCol = cmSkyCol * (cmSkyW / cmEffTotal);
                float cmLightPop = 0.0;
                vec3 cmRawScr = vec3(0.0);
                if (cmHasScreen > 0.5) {
                  cmRawScr = cmAccum / cmWeight;
                  float cmLuma = dot(cmRawScr, vec3(0.299, 0.587, 0.114));
                  // Wide smooth ramp keeps lit building windows bright at night without strobing as texels shift
                  cmLightPop = smoothstep(0.05, 0.52, cmLuma);
                  float cmScrGain = 1.22 + cmDay * 0.34 + cmEnvObjVis * 0.42 + cmNightBoost * (1.40 + cmLightPop * 1.85);
                  vec3 cmNightLift = sqrt(max(cmRawScr, vec3(0.0))) * 0.10 * cmNightBoost * cmLightPop;
                  vec3 cmScreenCol = min(
                    cmRawScr * cmScrGain + cmNightLift,
                    vec3(1.48 + cmDay * 0.30 + cmEnvObjVis * 0.26 + cmNightBoost * 1.05)
                  );
                  cmCol += cmScreenCol * (cmScrW / cmEffTotal);
                }

                // Balanced glossy clearcoat Fresnel: clearly luminous broadside while still preserving base paint
                float f1 = 1.0 - cmNdotV;
                float fresnelFloor = 0.26 + cmDay * 0.14 + cmDayClear * 0.08 + cmNightBoost * 0.28;
                float fExp = 2.4 - cmDay * 0.4 - cmNightBoost * 0.55;
                float fPow = f1 > 0.0005 ? pow(f1, fExp) : 0.0;
                float cmFresnel = fresnelFloor + (1.0 - fresnelFloor) * fPow;
                float distFade = 1.0 - smoothstep(45.0, 90.0, sqrt(cmDistSq));
                vec3 cmTint = mix(vec3(1.0), diffuseColor.rgb * 1.15 + vec3(0.25), 0.12);
                float envBoost = (1.05 + cmDayClear * 0.52 + cmDay * (0.36 + cmClear * 0.32) + cmEnvObjVis * 0.32 + cmNightBoost * (1.15 + cmLightPop * 0.65) + cmWet * 0.22) * cmPresence;
                float cmCoverage = clamp(cmSkyW + cmScrW * (1.0 + cmNightBoost * 0.90), 0.0, 1.0);
                float cmMix = clamp(
                  uCarMirrorStrength * uCarMirrorGloss * cmFresnel * distFade * cmCoverage * envBoost,
                  0.0,
                  min(0.88, 0.56 + cmPresence * 0.10 + cmDay * 0.09 + cmDayClear * 0.08 + cmNightBoost * 0.20)
                );
                reflectedLight.directDiffuse *= (1.0 - cmMix * (0.26 + cmDay * 0.16 + cmNightBoost * 0.14));
                reflectedLight.indirectDiffuse *= (1.0 - cmMix * (0.30 + cmDay * 0.16 + cmNightBoost * 0.16));
                reflectedLight.indirectSpecular = mix(reflectedLight.indirectSpecular, cmCol * cmTint, cmMix * (0.92 + cmDay * 0.05 + cmNightBoost * 0.06));
                reflectedLight.indirectSpecular += cmCol * cmTint * cmMix * (0.14 + cmDay * 0.16 + cmEnvObjVis * 0.14 + cmNightBoost * (0.26 + cmLightPop * 0.42));
                // Dedicated specular gleam so glowing rows of building windows read clearly even at default slider
                if (cmHasScreen > 0.5 && cmNightBoost > 0.05) {
                  float cmNightScale = clamp(uCarMirrorStrength / 0.24, 0.25, 1.85);
                  reflectedLight.indirectSpecular += cmRawScr * cmLightPop * cmNightBoost * cmEnvSideMask * distFade * uCarMirrorGloss * cmNightScale * 0.62;
                }
              }
            }
          }
        }`
      );
  };

  // Translucent sky-glint automotive glass reflecting both the live skybox and passing environment objects
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x9ccbf9,
    roughness: 0.06,
    metalness: 0.42,
    envMapIntensity: 1.55,
    transparent: true,
    opacity: 0.30,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  glassMat.customProgramCacheKey = () => 'caldas-vehicle-glass-mirror-v8';
  glassMat.onBeforeCompile = (shader) => {
    shader.uniforms.tCarMirror = sharedMirror.tCarMirror;
    shader.uniforms.uCarMirrorViewProj = sharedMirror.uCarMirrorViewProj;
    shader.uniforms.uCarMirrorStrength = sharedMirror.uCarMirrorStrength;
    shader.uniforms.uCarMirrorTexel = sharedMirror.uCarMirrorTexel;
    shader.uniforms.uCarMirrorNight = sharedMirror.uCarMirrorNight;
    shader.uniforms.uCarMirrorWetness = sharedMirror.uCarMirrorWetness;
    shader.uniforms.uCarMirrorClearness = sharedMirror.uCarMirrorClearness;
    shader.uniforms.uCarMirrorSkyTop = sharedMirror.uCarMirrorSkyTop;
    shader.uniforms.uCarMirrorSkyHorizon = sharedMirror.uCarMirrorSkyHorizon;
    shader.uniforms.uCarMirrorSunDir = sharedMirror.uCarMirrorSunDir;
    shader.uniforms.uCarMirrorSunColor = sharedMirror.uCarMirrorSunColor;
    shader.uniforms.uCarMirrorSunGlow = sharedMirror.uCarMirrorSunGlow;
    shader.uniforms.uCarMirrorSolarPresence = sharedMirror.uCarMirrorSolarPresence;
    shader.uniforms.uCarMirrorGloss = mirrorGlossUniform;

    shader.vertexShader =
      'varying vec3 vCaldasGlassWorldPos;\n' +
      'varying vec3 vCaldasGlassWorldNormal;\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vCaldasGlassWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vCaldasGlassWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`
      );
    shader.fragmentShader =
      'varying vec3 vCaldasGlassWorldPos;\n' +
      'varying vec3 vCaldasGlassWorldNormal;\n' +
      'uniform sampler2D tCarMirror;\n' +
      'uniform mat4 uCarMirrorViewProj;\n' +
      'uniform float uCarMirrorStrength;\n' +
      'uniform vec2 uCarMirrorTexel;\n' +
      'uniform float uCarMirrorNight;\n' +
      'uniform float uCarMirrorWetness;\n' +
      'uniform float uCarMirrorClearness;\n' +
      'uniform vec3 uCarMirrorSkyTop;\n' +
      'uniform vec3 uCarMirrorSkyHorizon;\n' +
      'uniform vec3 uCarMirrorSunDir;\n' +
      'uniform vec3 uCarMirrorSunColor;\n' +
      'uniform float uCarMirrorSunGlow;\n' +
      'uniform float uCarMirrorSolarPresence;\n' +
      'uniform float uCarMirrorGloss;\n' +
      shader.fragmentShader.replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        {
          if (uCarMirrorStrength > 0.005 && uCarMirrorGloss > 0.01) {
            vec3 gToCam = cameraPosition - vCaldasGlassWorldPos;
            float gDistSq = dot(gToCam, gToCam);
            if (gDistSq < 8100.0) {
              vec3 gV = gToCam * inversesqrt(max(gDistSq, 1e-4));
              vec3 gN = normalize(gl_FrontFacing ? vCaldasGlassWorldNormal : -vCaldasGlassWorldNormal);
              float gNdotV = clamp(dot(gN, gV), 0.0, 1.0);
              vec3 gR = reflect(-gV, gN);

              float gForwardAlign = 1.0 - 2.0 * gNdotV * gNdotV;
              float gRayAngleBoost = 0.72 + 0.28 * smoothstep(-0.35, 0.45, gForwardAlign);
              vec3 gProbeDir = normalize(vec3(gR.x, max(gR.y, 0.0) + 0.14, gR.z));
              float gAboveGroundRay = smoothstep(-0.38, -0.06, gProbeDir.y);
              float gRayGate = gRayAngleBoost * gAboveGroundRay;

              vec4 gSelfClip = uCarMirrorViewProj * vec4(vCaldasGlassWorldPos, 1.0);
              vec2 gSelfUv = (gSelfClip.xy / max(gSelfClip.w, 1e-4)) * 0.5 + 0.5;
              vec4 gClip1 = uCarMirrorViewProj * vec4(vCaldasGlassWorldPos + gProbeDir * 10.5, 1.0);
              vec4 gClip2 = uCarMirrorViewProj * vec4(vCaldasGlassWorldPos + gProbeDir * 24.0, 1.0);

              vec3 gAccum = vec3(0.0);
              float gWeight = 0.0;

              if (gClip1.w > 0.5) {
                vec2 gRawUv1 = (gClip1.xy / gClip1.w) * 0.5 + 0.5;
                vec2 guv1 = (gRawUv1 - gSelfUv) * vec2(1.18, 1.04) + gSelfUv;
                float gEdge1 = smoothstep(0.01, 0.11, guv1.x) * smoothstep(0.99, 0.89, guv1.x)
                             * smoothstep(0.01, 0.12, guv1.y) * smoothstep(0.99, 0.88, guv1.y);
                float gSep1 = smoothstep(0.02, 0.075, length(gRawUv1 - gSelfUv));
                float gw1 = gEdge1 * gSep1 * gRayGate * 0.60;
                if (gw1 > 0.005) {
                  gAccum += texture2D(tCarMirror, guv1).rgb * gw1;
                  gWeight += gw1;
                }
              }

              if (gClip2.w > 0.5) {
                vec2 gRawUv2 = (gClip2.xy / gClip2.w) * 0.5 + 0.5;
                vec2 guv2 = (gRawUv2 - gSelfUv) * vec2(1.14, 1.03) + gSelfUv;
                float gEdge2 = smoothstep(0.01, 0.11, guv2.x) * smoothstep(0.99, 0.89, guv2.x)
                             * smoothstep(0.01, 0.12, guv2.y) * smoothstep(0.99, 0.88, guv2.y);
                float gSep2 = smoothstep(0.03, 0.09, length(gRawUv2 - gSelfUv));
                float gw2 = gEdge2 * gSep2 * gRayGate * 0.40;
                if (gw2 > 0.005) {
                  gAccum += texture2D(tCarMirror, guv2).rgb * gw2;
                  gWeight += gw2;
                }
              }

              float gNight = clamp(uCarMirrorNight, 0.0, 1.0);
              float gNightBoost = smoothstep(0.15, 0.92, gNight);
              float gWet = clamp(uCarMirrorWetness, 0.0, 1.0);
              float gClear = clamp(uCarMirrorClearness, 0.0, 1.0);
              float gPresence = clamp(uCarMirrorSolarPresence, 0.0, 1.0);
              float gDay = smoothstep(0.80, 1.0, gPresence);
              vec3 gSunD = normalize(uCarMirrorSunDir + vec3(0.0, 1e-5, 0.0));
              float gSunElev = clamp(gSunD.y, 0.0, 1.0);
              float gSunHeight = gSunElev > 0.0005 ? pow(gSunElev, 0.72) : 0.0;
              float gEnvVis = gClear * gSunHeight * min(1.0, max(1.0 - gNight, 0.0) * 1.15);

              float gSkyH = max(gR.y, 0.0);
              float gSkyT = gSkyH > 0.0005 ? pow(gSkyH, 0.52) : 0.0;
              vec3 gSkyCol = mix(
                uCarMirrorSkyHorizon * 0.52 + uCarMirrorSkyTop * 0.08,
                mix(uCarMirrorSkyHorizon, uCarMirrorSkyTop, gSkyT),
                smoothstep(-0.45, 0.06, gR.y)
              );
              if (uCarMirrorSunGlow > 0.01) {
                float gMu = max(dot(gR, gSunD), 0.0);
                float gHalo = gMu > 0.0005 ? (pow(gMu, 12.0) * 0.36 + pow(gMu, 72.0) * 0.65) : 0.0;
                float gSpec = smoothstep(0.992, 0.9985, gMu) * 1.05;
                gSkyCol += uCarMirrorSunColor * (gHalo + gSpec) * uCarMirrorSunGlow;
              }
              gSkyCol = min(gSkyCol * (0.98 + gDay * 0.16 + gClear * 0.14 + (1.0 - gPresence) * 0.18), vec3(1.56 + gDay * 0.24));

              float gHasScreen = step(0.01, gWeight);
              float gScrShare = min(0.94, gHasScreen * gWeight * (0.60 + gDay * 0.18 + gEnvVis * 0.30 + gNightBoost * 0.62));
              float gSkyShare = max(0.10, 1.0 - gScrShare);
              vec3 gReflCol = gSkyCol * gSkyShare;
              float gLightPop = 0.0;
              vec3 gRawScr = vec3(0.0);
              if (gHasScreen > 0.5) {
                gRawScr = gAccum / gWeight;
                float gLuma = dot(gRawScr, vec3(0.299, 0.587, 0.114));
                gLightPop = smoothstep(0.05, 0.52, gLuma);
                vec3 gNightLift = sqrt(max(gRawScr, vec3(0.0))) * 0.10 * gNightBoost * gLightPop;
                vec3 gScrCol = min(
                  gRawScr * (1.22 + gDay * 0.32 + gEnvVis * 0.40 + gNightBoost * (1.35 + gLightPop * 1.60)) + gNightLift,
                  vec3(1.55 + gDay * 0.28 + gNightBoost * 0.85)
                );
                gReflCol += gScrCol * gScrShare;
              }

              float gf1 = 1.0 - gNdotV;
              float gfPow = gf1 > 0.0005 ? pow(gf1, 2.35 - gDay * 0.35 - gNightBoost * 0.5) : 0.0;
              float gFresnelFloor = 0.24 + gDay * 0.14 + gNightBoost * 0.28;
              float gFresnel = gFresnelFloor + (1.0 - gFresnelFloor) * gfPow;
              float gDistFade = 1.0 - smoothstep(45.0, 90.0, sqrt(gDistSq));
              float gBoost = (1.06 + gDay * 0.44 + gEnvVis * 0.38 + gNightBoost * (1.0 + gLightPop * 0.55) + gWet * 0.22) * (0.76 + gPresence * 0.24);
              float gMix = clamp(
                uCarMirrorStrength * min(1.16, uCarMirrorGloss + 0.14) * gFresnel * gDistFade * gBoost,
                0.0,
                min(0.90, 0.80 + gDay * 0.06 + gNightBoost * 0.09)
              );
              reflectedLight.indirectSpecular = mix(reflectedLight.indirectSpecular, gReflCol, gMix * (0.92 + gDay * 0.05 + gNightBoost * 0.06));
              reflectedLight.indirectSpecular += gReflCol * gMix * (0.20 + gDay * 0.14 + gNightBoost * (0.26 + gLightPop * 0.32));
              if (gHasScreen > 0.5 && gNightBoost > 0.05) {
                float gNightScale = clamp(uCarMirrorStrength / 0.24, 0.25, 1.85);
                reflectedLight.indirectSpecular += gRawScr * gLightPop * gNightBoost * gDistFade * uCarMirrorGloss * gNightScale * 0.52;
              }
              // Grazing automotive glass turns noticeably more mirror-like while straight-on stays smoky and translucent
              diffuseColor.a = clamp(diffuseColor.a + gMix * (0.16 + gDay * 0.12 + gNightBoost * 0.14 + (0.32 + gDay * 0.08 + gNightBoost * 0.08) * gfPow), diffuseColor.a, 0.76 + gDay * 0.08 + gNightBoost * 0.08);
            }
          }
        }`
      );
  };

  const headlightLenses = new THREE.MeshStandardMaterial({
    color: 0xfef9c3,
    emissive: 0xfef08a,
    emissiveIntensity: 0.4,
    roughness: 0.15,
  });

  const taillightMat = new THREE.MeshStandardMaterial({
    color: 0xdc2626,
    emissive: 0x991b1b,
    emissiveIntensity: 0.45,
    roughness: 0.25,
  });

  const wheelHubs: THREE.Group[] = [];
  const wheels: THREE.Object3D[] = [];
  const frontSteerPivots: THREE.Group[] = [];
  const shadowCasts: THREE.Object3D[] = [];
  let motoForkPivot: THREE.Group | null = null;
  let hoodPivot: THREE.Group | null = null;
  let trunkPivot: THREE.Group | null = null;
  let hoodIntactMesh: THREE.Mesh | null = null;
  let hoodDamagedMesh: THREE.Mesh | null = null;
  let trunkIntactMesh: THREE.Mesh | null = null;
  let trunkDamagedMesh: THREE.Mesh | null = null;
  let leftDoorIntactMesh: THREE.Mesh | null = null;
  let leftDoorDamagedMesh: THREE.Mesh | null = null;
  let leftDoorTrimIntactMesh: THREE.Mesh | null = null;
  let leftDoorTrimDamagedMesh: THREE.Mesh | null = null;
  let leftDoorBandIntactMesh: THREE.Mesh | null = null;
  let leftDoorBandDamagedMesh: THREE.Mesh | null = null;
  let rightDoorIntactMesh: THREE.Mesh | null = null;
  let rightDoorDamagedMesh: THREE.Mesh | null = null;
  let rightDoorTrimIntactMesh: THREE.Mesh | null = null;
  let rightDoorTrimDamagedMesh: THREE.Mesh | null = null;
  let rightDoorBandIntactMesh: THREE.Mesh | null = null;
  let rightDoorBandDamagedMesh: THREE.Mesh | null = null;
  let leftDoorDecalIntactMesh: THREE.Mesh | null = null;
  let leftDoorDecalDamagedMesh: THREE.Mesh | null = null;
  let rightDoorDecalIntactMesh: THREE.Mesh | null = null;
  let rightDoorDecalDamagedMesh: THREE.Mesh | null = null;
  let steeringWheel: THREE.Object3D | null = null;
  let driverDoorPivot: THREE.Group | null = null;
  let rightDoorPivot: THREE.Group | null = null;
  let sirenRedMat: THREE.MeshStandardMaterial | null = null;
  let sirenBlueMat: THREE.MeshStandardMaterial | null = null;
  const accentMeshes: THREE.Mesh[] = [];
  let frontGlassMesh: THREE.Mesh | null = null;
  let rearGlassMesh: THREE.Mesh | null = null;
  let rightGlassMesh: THREE.Mesh | null = null;
  let leftQuarterGlassMesh: THREE.Mesh | null = null;
  let doorGlassMesh: THREE.Mesh | null = null;
  let brokenFrontGlassMesh: THREE.Mesh | null = null;
  let brokenRearGlassMesh: THREE.Mesh | null = null;
  let brokenRightGlassMesh: THREE.Mesh | null = null;
  let brokenLeftQuarterGlassMesh: THREE.Mesh | null = null;
  let brokenDoorGlassMesh: THREE.Mesh | null = null;
  let lod2Mesh: THREE.Mesh;

  const shadowMesh = new THREE.Mesh(assets.shadowGeo, assets.shadowMat);
  shadowMesh.position.y = 0.025;
  shadowMesh.scale.set(v.lengthM * 1.18, 1, v.widthM * 1.35);
  root.add(shadowMesh);

  const wheelRadius = spec.wheelRadius;

  if (v.kind === 'police_moto') {
    // Colombian Policía Nacional dual-sport motorcycle (Honda XRE 300 style, reference images 1 & 2)
    driverSeatAnchor.position.set(-0.06, 0.86, 0);
    freezeStaticObject(driverSeatAnchor);
    if (passengerSeatAnchor) {
      passengerSeatAnchor.position.set(-0.50, 0.90, 0);
      freezeStaticObject(passengerSeatAnchor);
    }

    const addPart = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      px: number,
      py: number,
      pz: number,
      rx = 0,
      ry = 0,
      rz = 0,
      castShad = false
    ) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(px, py, pz);
      m.rotation.set(rx, ry, rz);
      m.castShadow = castShad && !isSoftwareGl;
      if (m.castShadow) shadowCasts.push(m);
      freezeStaticObject(m);
      lod0Group.add(m);
      return m;
    };

    const limeMat = bodyMat;
    const navyMat = assets.policeNavyMat;
    const blackMat = assets.darkTrimMat;
    const tireMat = assets.tireMat;
    const chromeMat = assets.chromeMat;
    const rimMat = assets.rimMat;

    // 1. Dark steel cradle frame + silver engine block & skid plate
    addPart(new THREE.BoxGeometry(1.18, 0.34, 0.24), blackMat, -0.02, 0.56, 0, 0, 0, 0, true);
    addPart(new THREE.BoxGeometry(0.42, 0.32, 0.30), chromeMat, 0.14, 0.44, 0, 0, 0, -0.10);
    addPart(new THREE.CylinderGeometry(0.11, 0.12, 0.28, 10), chromeMat, 0.18, 0.54, 0, Math.PI * 0.5, 0, -0.22);
    addPart(new THREE.BoxGeometry(0.40, 0.05, 0.26), blackMat, 0.12, 0.28, 0, 0, 0, 0.10);

    // 2. Tubular black crash bars / engine guard curving out on left & right sides (Image 1)
    for (const side of [-1, 1] as const) {
      addPart(new THREE.CylinderGeometry(0.022, 0.022, 0.44, 8), blackMat, 0.32, 0.50, side * 0.27, 0.28, 0, -0.45);
      addPart(new THREE.CylinderGeometry(0.022, 0.022, 0.38, 8), blackMat, 0.14, 0.34, side * 0.29, 0, 0, Math.PI * 0.5);
      addPart(new THREE.CylinderGeometry(0.022, 0.022, 0.26, 8), blackMat, -0.02, 0.45, side * 0.24, -0.25, 0, 0.30);
    }

    // 3. Silver rectangular rear swingarm + upswept black exhaust muffler on right side (+Z)
    for (const side of [-1, 1] as const) {
      addPart(new THREE.BoxGeometry(0.70, 0.065, 0.045), chromeMat, -0.44, 0.38, side * 0.155, 0, 0, -0.05);
    }
    addPart(new THREE.CylinderGeometry(0.024, 0.026, 0.72, 8), blackMat, -0.06, 0.34, 0.20, 0, 0, Math.PI * 0.5);
    addPart(new THREE.BoxGeometry(0.56, 0.13, 0.105), blackMat, -0.58, 0.54, 0.19, 0, 0, 0.32, true);
    addPart(new THREE.CylinderGeometry(0.030, 0.030, 0.10, 8), chromeMat, -0.87, 0.64, 0.19, 0, 0, Math.PI * 0.5 - 0.32);

    // 4. Sculpted Honda XRE 300 neon lime-green fuel tank, side radiator shrouds & rear tail
    addPart(new THREE.BoxGeometry(0.52, 0.30, 0.38), limeMat, 0.24, 0.88, 0, 0, 0, -0.18, true);
    addPart(new THREE.BoxGeometry(0.46, 0.42, 0.075), limeMat, 0.38, 0.80, -0.21, 0.10, 0.12, -0.34, true);
    addPart(new THREE.BoxGeometry(0.46, 0.42, 0.075), limeMat, 0.38, 0.80, 0.21, -0.10, -0.12, -0.34, true);
    // Tail fairings tapering upward behind seat
    addPart(new THREE.BoxGeometry(0.68, 0.22, 0.30), limeMat, -0.58, 0.79, 0, 0, 0, 0.18, true);
    addPart(new THREE.BoxGeometry(0.32, 0.07, 0.16), blackMat, -0.96, 0.74, 0, 0, 0, -0.52);

    // Crisp side "POLICÍA" navy diagonal decal + checkerboard shrouds + unit number "17-1-2781" (Images 1 & 2)
    for (const side of [-1, 1] as const) {
      const zOut = side * 0.258;
      const rotY = side > 0 ? 0 : Math.PI;
      // Diagonal navy "POLICÍA" band with Colombian flag
      addPart(new THREE.PlaneGeometry(0.50, 0.15), assets.policeMotoShroudMat, 0.41, 0.96, zOut, 0, rotY, side > 0 ? -0.32 : 0.32);
      // Battenberg navy-lime checkerboard lower radiator shroud
      addPart(new THREE.PlaneGeometry(0.28, 0.28), assets.policeMotoCheckerPanelMat, 0.36, 0.71, zOut, 0, rotY, side > 0 ? -0.26 : 0.26);
      // Rear lime tail unit stencil ("17-1-2781") clear of exhaust
      addPart(new THREE.PlaneGeometry(0.32, 0.095), assets.policeMotoUnitMat, -0.54, 0.83, side * 0.162, 0, rotY, side > 0 ? 0.18 : -0.18);
    }

    // 5. Continuous stepped black dual seat long enough for 2 officers
    addPart(new THREE.BoxGeometry(0.50, 0.115, 0.30), tireMat, -0.05, 0.84, 0, 0, 0, 0.03);
    addPart(new THREE.BoxGeometry(0.48, 0.12, 0.31), tireMat, -0.46, 0.885, 0, 0, 0, 0.10);

    // 6. Rounded neon lime-green rear top box (maletero/baúl) with crisp exposed navy-lime checkerboard band (Images 1 & 2)
    addPart(new THREE.BoxGeometry(0.40, 0.06, 0.30), blackMat, -0.94, 0.86, 0);
    // Lower black half of rounded top box
    const boxBotGeo = new THREE.SphereGeometry(0.238, 18, 10, 0, Math.PI * 2, Math.PI * 0.54, Math.PI * 0.46);
    const boxBot = new THREE.Mesh(boxBotGeo, blackMat);
    boxBot.position.set(-0.96, 1.01, 0);
    boxBot.scale.set(1.06, 0.68, 1.02);
    freezeStaticObject(boxBot);
    lod0Group.add(boxBot);
    // Upper neon lime-green dome lid of top box
    const boxTopGeo = new THREE.SphereGeometry(0.242, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.44);
    const boxTop = new THREE.Mesh(boxTopGeo, limeMat);
    boxTop.position.set(-0.96, 1.03, 0);
    boxTop.scale.set(1.06, 0.72, 1.02);
    boxTop.castShadow = !isSoftwareGl;
    if (boxTop.castShadow) shadowCasts.push(boxTop);
    freezeStaticObject(boxTop);
    lod0Group.add(boxTop);
    // Prominent wraparound navy/lime checkerboard band proud of the equator seam
    const boxBandGeo = new THREE.CylinderGeometry(0.258, 0.254, 0.108, 22, 1, true);
    const boxBand = new THREE.Mesh(boxBandGeo, assets.policeMotoTopBoxBandMat);
    boxBand.position.set(-0.96, 1.02, 0);
    boxBand.scale.set(1.08, 1, 1.04);
    freezeStaticObject(boxBand);
    lod0Group.add(boxBand);

    // 7. Taillight + compact red/blue police strobe LED pods (hooked to sirenRedMat / sirenBlueMat!)
    addPart(new THREE.BoxGeometry(0.08, 0.08, 0.16), taillightMat, -1.04, 0.84, 0);
    sirenRedMat = new THREE.MeshStandardMaterial({
      color: 0xef4444,
      emissive: 0xdc2626,
      emissiveIntensity: 0.2,
      roughness: 0.2,
    });
    sirenBlueMat = new THREE.MeshStandardMaterial({
      color: 0x3b82f6,
      emissive: 0x2563eb,
      emissiveIntensity: 0.2,
      roughness: 0.2,
    });
    // Crash-bar front strobes + rear tail strobes
    addPart(new THREE.BoxGeometry(0.06, 0.045, 0.09), sirenRedMat, 0.44, 0.62, -0.30);
    addPart(new THREE.BoxGeometry(0.06, 0.045, 0.09), sirenBlueMat, 0.44, 0.62, 0.30);
    addPart(new THREE.BoxGeometry(0.055, 0.045, 0.08), sirenBlueMat, -1.10, 0.86, -0.14);
    addPart(new THREE.BoxGeometry(0.055, 0.045, 0.08), sirenRedMat, -1.10, 0.86, 0.14);

    // 8. Steering fork pivot: iconic XRE 300 HIGH beak fender, low mudguard, headlight cowl, visor, handlebars & mirrors
    const forkPivot = new THREE.Group();
    forkPivot.position.set(spec.wheels[0].x, wheelRadius, 0);
    const addFork = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      px: number,
      py: number,
      pz: number,
      rx = 0,
      ry = 0,
      rz = 0
    ) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(px, py, pz);
      m.rotation.set(rx, ry, rz);
      freezeStaticObject(m);
      forkPivot.add(m);
    };
    // Silver telescopic fork legs
    addFork(new THREE.CylinderGeometry(0.030, 0.028, 0.80, 8), chromeMat, -0.09, 0.38, -0.115, 0, 0, 0.34);
    addFork(new THREE.CylinderGeometry(0.030, 0.028, 0.80, 8), chromeMat, -0.09, 0.38, 0.115, 0, 0, 0.34);
    // Low front mudguard hugging front knobby tire
    addFork(new THREE.BoxGeometry(0.42, 0.06, 0.16), limeMat, 0.04, 0.38, 0, 0, 0, -0.08);
    // Iconic sleek downward-sweeping XRE 300 HIGH beak front fender (extruded profile matching Image 1 & 2)
    const beakShape = new THREE.Shape();
    beakShape.moveTo(-0.18, 0.06);
    beakShape.lineTo(0.06, 0.08);
    beakShape.quadraticCurveTo(0.32, 0.02, 0.50, -0.10);
    beakShape.lineTo(0.49, -0.13);
    beakShape.quadraticCurveTo(0.26, -0.05, -0.12, -0.02);
    beakShape.closePath();
    const beakGeo = new THREE.ExtrudeGeometry(beakShape, {
      depth: 0.14,
      bevelEnabled: true,
      bevelThickness: 0.015,
      bevelSize: 0.012,
      bevelSegments: 2,
    });
    beakGeo.translate(0, 0, -0.07);
    addFork(beakGeo, limeMat, 0.01, 0.62, 0, 0, 0, 0);
    // Upright sculpted rally headlight cowl + dark brow visor
    addFork(new THREE.BoxGeometry(0.27, 0.26, 0.30), limeMat, -0.09, 0.74, 0, 0, 0, -0.26);
    addFork(new THREE.BoxGeometry(0.14, 0.24, 0.24), limeMat, -0.17, 0.91, 0, 0, 0, 0.36);
    addFork(new THREE.BoxGeometry(0.055, 0.12, 0.22), navyMat, -0.11, 0.91, 0, 0, 0, 0.36);
    // Clear angled headlight lens
    addFork(new THREE.BoxGeometry(0.09, 0.15, 0.21), headlightLenses, 0.04, 0.72, 0, 0, 0, -0.24);
    // Wide dual-sport handlebars, black grips & tall mirrors (pulled closer to rider hands)
    addFork(new THREE.CylinderGeometry(0.022, 0.022, 0.78, 8), blackMat, -0.29, 0.88, 0, Math.PI * 0.5, 0, 0);
    addFork(new THREE.CylinderGeometry(0.028, 0.028, 0.16, 8), tireMat, -0.29, 0.88, -0.34, Math.PI * 0.5, 0, 0);
    addFork(new THREE.CylinderGeometry(0.028, 0.028, 0.16, 8), tireMat, -0.29, 0.88, 0.34, Math.PI * 0.5, 0, 0);
    for (const side of [-1, 1] as const) {
      addFork(new THREE.CylinderGeometry(0.008, 0.008, 0.24, 6), blackMat, -0.27, 1.00, side * 0.31, side * 0.18, 0, 0);
      addFork(new THREE.BoxGeometry(0.03, 0.08, 0.11), blackMat, -0.27, 1.12, side * 0.34, 0, side * 0.22, 0);
    }
    lod0Group.add(forkPivot);
    motoForkPivot = forkPivot;

    // 9. Spoked dual-sport wheel assemblies (silver rim ring + brake disc + crossing spokes + knobby tire)
    const wheelScale = wheelRadius / 0.32;
    for (let i = 0; i < spec.wheels.length; i++) {
      const wm = spec.wheels[i];
      const hub = new THREE.Group();
      hub.position.set(wm.x, wm.radius, wm.z);
      const wAsm = makeWheelAssembly(assets, true, isSoftwareGl, shadowCasts, wheelScale);
      const disc = new THREE.Mesh(
        new THREE.CylinderGeometry(0.125, 0.125, 0.014, 14),
        rimMat
      );
      disc.rotation.x = Math.PI * 0.5;
      disc.position.z = i === 0 ? 0.078 : -0.078;
      freezeStaticObject(disc);
      wAsm.add(disc);
      // Outer silver spoke ring for authentic dual-sport look (Images 1 & 2)
      const rimRing = new THREE.Mesh(
        new THREE.TorusGeometry(0.228, 0.016, 6, 18),
        chromeMat
      );
      freezeStaticObject(rimRing);
      wAsm.add(rimRing);
      for (let s = 0; s < 5; s++) {
        const sp = new THREE.Mesh(
          new THREE.BoxGeometry(0.011, 0.44, 0.012),
          chromeMat
        );
        sp.rotation.z = (s * Math.PI) / 5;
        freezeStaticObject(sp);
        wAsm.add(sp);
      }
      hub.add(wAsm);
      if (i === 1) {
        const rearStrut = new THREE.Mesh(assets.strutGeo, blackMat);
        rearStrut.position.set(-0.06, 0.18, 0);
        rearStrut.rotation.z = 0.32;
        rearStrut.scale.set(0.65, 0.85, 0.65);
        freezeStaticObject(rearStrut);
        hub.add(rearStrut);
      }
      wheelsGroup.add(hub);
      wheelHubs.push(hub);
      wheels.push(wAsm);
      if (wm.steers) frontSteerPivots.push(hub);
    }

    // Lightweight LOD1/LOD2 neon lime-green proxies
    const lod1B = new THREE.Mesh(assets.motoLod1Body, limeMat);
    const lod1T = new THREE.Mesh(assets.motoLod1Trim, navyMat);
    freezeStaticObject(lod1B);
    freezeStaticObject(lod1T);
    lod1Group.add(lod1B, lod1T);
    lod2Mesh = new THREE.Mesh(assets.motoLod2Box, limeMat);
    lod2Mesh.visible = false;
    freezeStaticObject(lod2Mesh);
    chassisPivot.add(lod2Mesh);
  } else if (v.kind === 'moto') {
    const tpl = assets.motoTemplate;
    driverSeatAnchor.position.set(-0.18, 0.74, 0);
    freezeStaticObject(driverSeatAnchor);

    const frame = new THREE.Mesh(tpl.darkTrimGeo, assets.darkTrimMat);
    frame.castShadow = !isSoftwareGl;
    const chrome = new THREE.Mesh(tpl.chromeGeo, assets.chromeMat);
    const body = new THREE.Mesh(tpl.bodyGeo, bodyMat);
    body.castShadow = !isSoftwareGl;
    shadowCasts.push(frame, body);
    const seat = new THREE.Mesh(tpl.seatGeo, assets.tireMat);
    const tail = new THREE.Mesh(tpl.taillightGeo, taillightMat);
    freezeStaticObject(frame);
    freezeStaticObject(chrome);
    freezeStaticObject(body);
    freezeStaticObject(seat);
    freezeStaticObject(tail);
    lod0Group.add(frame, chrome, body, seat, tail);

    // Steering fork & headlight stay attached to chassisPivot (lean with bike),
    // while front & rear wheels sit independently in wheelsGroup clamped to the asphalt!
    const forkPivot = new THREE.Group();
    forkPivot.position.set(spec.wheels[0].x, wheelRadius, 0);
    const forkChrome = new THREE.Mesh(tpl.forkChromeGeo, assets.chromeMat);
    const forkBody = new THREE.Mesh(tpl.forkBodyGeo, bodyMat);
    const hLens = new THREE.Mesh(tpl.forkHeadlightGeo, headlightLenses);
    freezeStaticObject(forkChrome);
    freezeStaticObject(forkBody);
    freezeStaticObject(hLens);
    forkPivot.add(forkChrome, forkBody, hLens);
    lod0Group.add(forkPivot);
    motoForkPivot = forkPivot;

    const wheelScale = wheelRadius / 0.32;
    for (let i = 0; i < spec.wheels.length; i++) {
      const wm = spec.wheels[i];
      const hub = new THREE.Group();
      hub.position.set(wm.x, wm.radius, wm.z);
      const wAsm = makeWheelAssembly(assets, true, isSoftwareGl, shadowCasts, wheelScale);
      hub.add(wAsm);
      if (i === 1) {
        const rearStrut = new THREE.Mesh(assets.strutGeo, assets.darkTrimMat);
        rearStrut.position.set(-0.06, 0.18, 0);
        rearStrut.rotation.z = 0.32;
        rearStrut.scale.set(0.65, 0.85, 0.65);
        freezeStaticObject(rearStrut);
        hub.add(rearStrut);
      }
      wheelsGroup.add(hub);
      wheelHubs.push(hub);
      wheels.push(wAsm);
      if (wm.steers) {
        frontSteerPivots.push(hub);
      }
    }

    // Lightweight LOD1 proxy (2 draw calls, zero fork/chrome hierarchy)
    const lod1B = new THREE.Mesh(assets.motoLod1Body, bodyMat);
    const lod1T = new THREE.Mesh(assets.motoLod1Trim, assets.darkTrimMat);
    freezeStaticObject(lod1B);
    freezeStaticObject(lod1T);
    lod1Group.add(lod1B, lod1T);
    lod2Mesh = new THREE.Mesh(assets.motoLod2Box, bodyMat);
    lod2Mesh.visible = false;
    freezeStaticObject(lod2Mesh);
    chassisPivot.add(lod2Mesh);
  } else {
    const tplKey = `${v.kind}_${v.lengthM.toFixed(2)}_${v.widthM.toFixed(2)}`;
    let tpl = assets.carTemplates.get(tplKey);
    if (!tpl) {
      tpl = buildCarTemplate(v.kind, v.lengthM, v.widthM, assets.tireGeo);
      assets.carTemplates.set(tplKey, tpl);
    }

    let lod1BodyGeo = assets.carLod1Bodies.get(tplKey);
    let lod1TrimGeo = assets.carLod1Trims.get(tplKey);
    let lod2BoxGeo = assets.carLod2Boxes.get(tplKey);
    if (!lod1BodyGeo || !lod1TrimGeo || !lod2BoxGeo) {
      const isBus = v.kind === 'bus';
      const isSuv = v.kind === 'suv';
      const isPolice = v.kind === 'police';
      const isZapatico = v.kind === 'zapatico';
      const beltY = isBus ? 1.44 : isPolice ? 1.14 : isSuv ? 1.12 : 0.96;
      const roofY = isBus ? 2.66 : isSuv ? 1.86 : isPolice ? 1.84 : isZapatico ? 1.68 : 1.64;
      const cabLen = isBus
        ? v.lengthM * 0.94
        : isPolice
        ? 1.98
        : isSuv
        ? v.lengthM * 0.56
        : isZapatico
        ? v.lengthM * 0.66
        : v.lengthM * 0.46;
      const cabOffsetX = isBus ? -0.04 : isPolice ? 0.14 : isSuv ? -0.52 : isZapatico ? -0.44 : -0.22;
      lod1BodyGeo = mergeNormalized([
        placed(new THREE.BoxGeometry(v.lengthM * 0.96, beltY - 0.32, v.widthM * 0.94), 0, (beltY + 0.32) * 0.5, 0),
        placed(new THREE.BoxGeometry(cabLen * 0.86, 0.14, v.widthM * 0.84), cabOffsetX, roofY - 0.04, 0),
      ]);
      const lod1WheelParts: THREE.BufferGeometry[] = [
        placed(new THREE.BoxGeometry(cabLen * 0.88, roofY - beltY - 0.08, v.widthM * 0.82), cabOffsetX, (roofY + beltY) * 0.5, 0),
      ];
      for (let i = 0; i < spec.wheels.length; i++) {
        const wm = spec.wheels[i];
        lod1WheelParts.push(
          placed(new THREE.BoxGeometry(wm.radius * 2, wm.radius * 2, 0.28), wm.x, wm.radius, wm.z)
        );
      }
      lod1TrimGeo = mergeNormalized(lod1WheelParts);
      lod2BoxGeo = mergeNormalized(
        isPolice
          ? [
              placed(new THREE.BoxGeometry(v.lengthM * 0.94, beltY - 0.28, v.widthM * 0.9), 0, (beltY + 0.28) * 0.5, 0),
              placed(new THREE.BoxGeometry(cabLen * 0.9, roofY - beltY, v.widthM * 0.84), cabOffsetX, (roofY + beltY) * 0.5, 0),
            ]
          : [
              placed(new THREE.BoxGeometry(v.lengthM * 0.94, roofY - 0.22, v.widthM * 0.9), 0, (roofY + 0.22) * 0.5, 0),
            ]
      );
      assets.carLod1Bodies.set(tplKey, lod1BodyGeo);
      assets.carLod1Trims.set(tplKey, lod1TrimGeo);
      assets.carLod2Boxes.set(tplKey, lod2BoxGeo);
    }

    const lod1B = new THREE.Mesh(lod1BodyGeo, bodyMat);
    const lod1T = new THREE.Mesh(lod1TrimGeo, assets.darkTrimMat);
    freezeStaticObject(lod1B);
    freezeStaticObject(lod1T);
    lod1Group.add(lod1B, lod1T);
    lod2Mesh = new THREE.Mesh(lod2BoxGeo, bodyMat);
    lod2Mesh.visible = false;
    freezeStaticObject(lod2Mesh);
    chassisPivot.add(lod2Mesh);

    driverSeatAnchor.position.set(tpl.driverSeatPos[0], tpl.driverSeatPos[1], tpl.driverSeatPos[2]);
    if (passengerSeatAnchor) {
      passengerSeatAnchor.position.set(tpl.driverSeatPos[0], tpl.driverSeatPos[1], -tpl.driverSeatPos[2]);
    }
    freezeStaticObject(driverSeatAnchor);

    // Merged static meshes: cached template geometries with swappable intact/damaged panels
    const bodyMesh = new THREE.Mesh(tpl.bodyGeo, bodyMat);
    bodyMesh.castShadow = !isSoftwareGl;
    bodyMesh.receiveShadow = !isSoftwareGl;
    shadowCasts.push(bodyMesh);

    const trimMesh = new THREE.Mesh(tpl.darkTrimGeo, assets.darkTrimMat);
    const chromeMesh = new THREE.Mesh(tpl.chromeGeo, assets.chromeMat);
    const interiorMesh = new THREE.Mesh(tpl.interiorGeo, assets.interiorMat);
    const seatMesh = new THREE.Mesh(tpl.seatGeo, assets.seatMat);
    frontGlassMesh = new THREE.Mesh(tpl.frontGlassGeo, glassMat);
    rearGlassMesh = new THREE.Mesh(tpl.rearGlassGeo, glassMat);
    rightGlassMesh = new THREE.Mesh(tpl.rightGlassGeo, glassMat);
    brokenFrontGlassMesh = new THREE.Mesh(tpl.brokenFrontGlassGeo, assets.brokenGlassMat);
    brokenRearGlassMesh = new THREE.Mesh(tpl.brokenRearGlassGeo, assets.brokenGlassMat);
    brokenRightGlassMesh = new THREE.Mesh(tpl.brokenRightGlassGeo, assets.brokenGlassMat);
    brokenFrontGlassMesh.visible = false;
    brokenRearGlassMesh.visible = false;
    brokenRightGlassMesh.visible = false;
    const hlMesh = new THREE.Mesh(tpl.headlightGeo, headlightLenses);
    const tlMesh = new THREE.Mesh(tpl.taillightGeo, taillightMat);
    freezeStaticObject(bodyMesh);
    freezeStaticObject(trimMesh);
    freezeStaticObject(chromeMesh);
    freezeStaticObject(interiorMesh);
    freezeStaticObject(seatMesh);
    freezeStaticObject(frontGlassMesh);
    freezeStaticObject(rearGlassMesh);
    freezeStaticObject(rightGlassMesh);
    freezeStaticObject(brokenFrontGlassMesh);
    freezeStaticObject(brokenRearGlassMesh);
    freezeStaticObject(brokenRightGlassMesh);
    freezeStaticObject(hlMesh);
    freezeStaticObject(tlMesh);

    lod0Group.add(
      bodyMesh,
      trimMesh,
      chromeMesh,
      interiorMesh,
      seatMesh,
      frontGlassMesh,
      rightGlassMesh,
      brokenFrontGlassMesh,
      brokenRightGlassMesh,
      hlMesh,
      tlMesh
    );

    // Hinged Front Hood ("Capó") with intact vs predefined crumpled mesh
    hoodPivot = new THREE.Group();
    hoodPivot.position.set(tpl.hoodPos[0], tpl.hoodPos[1], tpl.hoodPos[2]);
    hoodIntactMesh = new THREE.Mesh(tpl.hoodGeo, bodyMat);
    hoodIntactMesh.castShadow = !isSoftwareGl;
    hoodIntactMesh.receiveShadow = !isSoftwareGl;
    hoodDamagedMesh = new THREE.Mesh(tpl.hoodDamagedGeo, bodyMat);
    hoodDamagedMesh.castShadow = !isSoftwareGl;
    hoodDamagedMesh.receiveShadow = !isSoftwareGl;
    hoodDamagedMesh.visible = false;
    freezeStaticObject(hoodIntactMesh);
    freezeStaticObject(hoodDamagedMesh);
    shadowCasts.push(hoodIntactMesh, hoodDamagedMesh);
    hoodPivot.add(hoodIntactMesh, hoodDamagedMesh);
    lod0Group.add(hoodPivot);

    // Hinged Rear Trunk/Tailgate ("Cajuela") with intact vs predefined crumpled mesh
    trunkPivot = new THREE.Group();
    trunkPivot.position.set(tpl.trunkPos[0], tpl.trunkPos[1], tpl.trunkPos[2]);
    trunkIntactMesh = new THREE.Mesh(tpl.trunkGeo, bodyMat);
    trunkIntactMesh.castShadow = !isSoftwareGl;
    trunkIntactMesh.receiveShadow = !isSoftwareGl;
    trunkDamagedMesh = new THREE.Mesh(tpl.trunkDamagedGeo, bodyMat);
    trunkDamagedMesh.castShadow = !isSoftwareGl;
    trunkDamagedMesh.receiveShadow = !isSoftwareGl;
    trunkDamagedMesh.visible = false;
    freezeStaticObject(trunkIntactMesh);
    freezeStaticObject(trunkDamagedMesh);
    shadowCasts.push(trunkIntactMesh, trunkDamagedMesh);
    trunkPivot.add(trunkIntactMesh, trunkDamagedMesh);
    if (tpl.trunkTrimGeo) {
      const ttMesh = new THREE.Mesh(tpl.trunkTrimGeo, assets.darkTrimMat);
      freezeStaticObject(ttMesh);
      trunkPivot.add(ttMesh);
    }
    if (tpl.trunkPlateGeo) {
      const tpMesh = new THREE.Mesh(tpl.trunkPlateGeo, assets.plateMat);
      freezeStaticObject(tpMesh);
      trunkPivot.add(tpMesh);
    }
    if (tpl.policeTailgateDecalGeo) {
      const tgdMesh = new THREE.Mesh(tpl.policeTailgateDecalGeo, assets.policeTailgateMat);
      freezeStaticObject(tgdMesh);
      trunkPivot.add(tgdMesh);
    }
    if (tpl.salantoRearBadgeGeo) {
      const srbMesh = new THREE.Mesh(tpl.salantoRearBadgeGeo, assets.salantoRearBadgeMat);
      freezeStaticObject(srbMesh);
      trunkPivot.add(srbMesh);
    }
    if (tpl.rearGlassOnTrunk) {
      trunkPivot.add(rearGlassMesh, brokenRearGlassMesh);
    } else {
      lod0Group.add(rearGlassMesh, brokenRearGlassMesh);
    }
    lod0Group.add(trunkPivot);

    if (tpl.leftQuarterGlassGeo && tpl.brokenLeftQuarterGlassGeo) {
      leftQuarterGlassMesh = new THREE.Mesh(tpl.leftQuarterGlassGeo, glassMat);
      brokenLeftQuarterGlassMesh = new THREE.Mesh(tpl.brokenLeftQuarterGlassGeo, assets.brokenGlassMat);
      brokenLeftQuarterGlassMesh.visible = false;
      freezeStaticObject(leftQuarterGlassMesh);
      freezeStaticObject(brokenLeftQuarterGlassMesh);
      lod0Group.add(leftQuarterGlassMesh, brokenLeftQuarterGlassMesh);
    }

    // Hinged driver-side door assembly (-Z) with intact vs predefined bent-inward panels
    const doorPivot = new THREE.Group();
    doorPivot.position.set(tpl.doorHingePos[0], tpl.doorHingePos[1], tpl.doorHingePos[2]);
    leftDoorIntactMesh = new THREE.Mesh(tpl.doorBodyGeo, bodyMat);
    leftDoorIntactMesh.castShadow = !isSoftwareGl;
    leftDoorIntactMesh.receiveShadow = !isSoftwareGl;
    leftDoorDamagedMesh = new THREE.Mesh(tpl.doorBodyDamagedGeo, bodyMat);
    leftDoorDamagedMesh.castShadow = !isSoftwareGl;
    leftDoorDamagedMesh.receiveShadow = !isSoftwareGl;
    leftDoorDamagedMesh.visible = false;
    shadowCasts.push(leftDoorIntactMesh, leftDoorDamagedMesh);
    leftDoorTrimIntactMesh = new THREE.Mesh(tpl.doorTrimGeo, assets.darkTrimMat);
    leftDoorTrimIntactMesh.receiveShadow = !isSoftwareGl;
    leftDoorTrimDamagedMesh = new THREE.Mesh(tpl.doorTrimDamagedGeo, assets.darkTrimMat);
    leftDoorTrimDamagedMesh.receiveShadow = !isSoftwareGl;
    leftDoorTrimDamagedMesh.visible = false;
    doorGlassMesh = new THREE.Mesh(tpl.doorGlassGeo, glassMat);
    brokenDoorGlassMesh = new THREE.Mesh(tpl.brokenDoorGlassGeo, assets.brokenGlassMat);
    brokenDoorGlassMesh.visible = false;
    freezeStaticObject(leftDoorIntactMesh);
    freezeStaticObject(leftDoorDamagedMesh);
    freezeStaticObject(leftDoorTrimIntactMesh);
    freezeStaticObject(leftDoorTrimDamagedMesh);
    freezeStaticObject(doorGlassMesh);
    freezeStaticObject(brokenDoorGlassMesh);
    doorPivot.add(
      leftDoorIntactMesh,
      leftDoorDamagedMesh,
      leftDoorTrimIntactMesh,
      leftDoorTrimDamagedMesh,
      doorGlassMesh,
      brokenDoorGlassMesh
    );
    if (tpl.doorBandGeo && tpl.doorBandDamagedGeo) {
      const bandMat =
        v.kind === 'police'
          ? assets.policeCheckerMat
          : getCachedAccentMat(assets, v.accentColor, 0.35);
      leftDoorBandIntactMesh = new THREE.Mesh(tpl.doorBandGeo, bandMat);
      leftDoorBandIntactMesh.receiveShadow = !isSoftwareGl;
      leftDoorBandDamagedMesh = new THREE.Mesh(tpl.doorBandDamagedGeo, bandMat);
      leftDoorBandDamagedMesh.receiveShadow = !isSoftwareGl;
      leftDoorBandDamagedMesh.visible = false;
      freezeStaticObject(leftDoorBandIntactMesh);
      freezeStaticObject(leftDoorBandDamagedMesh);
      doorPivot.add(leftDoorBandIntactMesh, leftDoorBandDamagedMesh);
      if (v.kind !== 'police') {
        accentMeshes.push(leftDoorBandIntactMesh, leftDoorBandDamagedMesh);
      }
    }
    if (tpl.policeDoorDecalLeftGeo && tpl.policeDoorDecalLeftDamagedGeo) {
      leftDoorDecalIntactMesh = new THREE.Mesh(tpl.policeDoorDecalLeftGeo, assets.policeDoorDecalMat);
      leftDoorDecalIntactMesh.receiveShadow = !isSoftwareGl;
      leftDoorDecalDamagedMesh = new THREE.Mesh(tpl.policeDoorDecalLeftDamagedGeo, assets.policeDoorDecalMat);
      leftDoorDecalDamagedMesh.receiveShadow = !isSoftwareGl;
      leftDoorDecalDamagedMesh.visible = false;
      freezeStaticObject(leftDoorDecalIntactMesh);
      freezeStaticObject(leftDoorDecalDamagedMesh);
      doorPivot.add(leftDoorDecalIntactMesh, leftDoorDecalDamagedMesh);
    }
    lod0Group.add(doorPivot);
    driverDoorPivot = doorPivot;

    // Passenger-side (+Z) hinged door assembly with intact vs predefined bent-inward panels
    const rightDoorGroup = new THREE.Group();
    rightDoorGroup.position.set(tpl.rightDoorPos[0], tpl.rightDoorPos[1], tpl.rightDoorPos[2]);
    rightDoorIntactMesh = new THREE.Mesh(tpl.rightDoorBodyGeo, bodyMat);
    rightDoorIntactMesh.castShadow = !isSoftwareGl;
    rightDoorIntactMesh.receiveShadow = !isSoftwareGl;
    rightDoorDamagedMesh = new THREE.Mesh(tpl.rightDoorBodyDamagedGeo, bodyMat);
    rightDoorDamagedMesh.castShadow = !isSoftwareGl;
    rightDoorDamagedMesh.receiveShadow = !isSoftwareGl;
    rightDoorDamagedMesh.visible = false;
    shadowCasts.push(rightDoorIntactMesh, rightDoorDamagedMesh);
    rightDoorTrimIntactMesh = new THREE.Mesh(tpl.rightDoorTrimGeo, assets.darkTrimMat);
    rightDoorTrimIntactMesh.receiveShadow = !isSoftwareGl;
    rightDoorTrimDamagedMesh = new THREE.Mesh(tpl.rightDoorTrimDamagedGeo, assets.darkTrimMat);
    rightDoorTrimDamagedMesh.receiveShadow = !isSoftwareGl;
    rightDoorTrimDamagedMesh.visible = false;
    freezeStaticObject(rightDoorIntactMesh);
    freezeStaticObject(rightDoorDamagedMesh);
    freezeStaticObject(rightDoorTrimIntactMesh);
    freezeStaticObject(rightDoorTrimDamagedMesh);
    rightDoorGroup.add(
      rightDoorIntactMesh,
      rightDoorDamagedMesh,
      rightDoorTrimIntactMesh,
      rightDoorTrimDamagedMesh
    );
    if (tpl.rightDoorBandGeo && tpl.rightDoorBandDamagedGeo) {
      const bandMat =
        v.kind === 'police'
          ? assets.policeCheckerMat
          : getCachedAccentMat(assets, v.accentColor, 0.35);
      rightDoorBandIntactMesh = new THREE.Mesh(tpl.rightDoorBandGeo, bandMat);
      rightDoorBandIntactMesh.receiveShadow = !isSoftwareGl;
      rightDoorBandDamagedMesh = new THREE.Mesh(tpl.rightDoorBandDamagedGeo, bandMat);
      rightDoorBandDamagedMesh.receiveShadow = !isSoftwareGl;
      rightDoorBandDamagedMesh.visible = false;
      freezeStaticObject(rightDoorBandIntactMesh);
      freezeStaticObject(rightDoorBandDamagedMesh);
      rightDoorGroup.add(rightDoorBandIntactMesh, rightDoorBandDamagedMesh);
      if (v.kind !== 'police') {
        accentMeshes.push(rightDoorBandIntactMesh, rightDoorBandDamagedMesh);
      }
    }
    if (tpl.policeDoorDecalRightGeo && tpl.policeDoorDecalRightDamagedGeo) {
      rightDoorDecalIntactMesh = new THREE.Mesh(tpl.policeDoorDecalRightGeo, assets.policeDoorDecalMat);
      rightDoorDecalIntactMesh.receiveShadow = !isSoftwareGl;
      rightDoorDecalDamagedMesh = new THREE.Mesh(tpl.policeDoorDecalRightDamagedGeo, assets.policeDoorDecalMat);
      rightDoorDecalDamagedMesh.receiveShadow = !isSoftwareGl;
      rightDoorDecalDamagedMesh.visible = false;
      freezeStaticObject(rightDoorDecalIntactMesh);
      freezeStaticObject(rightDoorDecalDamagedMesh);
      rightDoorGroup.add(rightDoorDecalIntactMesh, rightDoorDecalDamagedMesh);
    }
    lod0Group.add(rightDoorGroup);
    rightDoorPivot = rightDoorGroup;

    // Steering wheel & column
    const swGroup = new THREE.Group();
    swGroup.position.set(tpl.steeringWheelPos[0], tpl.steeringWheelPos[1], tpl.steeringWheelPos[2]);
    const swRim = new THREE.Mesh(assets.swRimGeo, assets.tireMat);
    const swSpoke = new THREE.Mesh(assets.swSpokeGeo, assets.darkTrimMat);
    freezeStaticObject(swRim);
    freezeStaticObject(swSpoke);
    swGroup.add(swRim, swSpoke);
    lod0Group.add(swGroup);
    steeringWheel = swGroup;

    if (tpl.extraSignGeo) {
      const sm = new THREE.Mesh(tpl.extraSignGeo, assets.taxiSignMat);
      freezeStaticObject(sm);
      lod0Group.add(sm);
    }
    if (tpl.plateGeo) {
      const pm = new THREE.Mesh(tpl.plateGeo, assets.plateMat);
      freezeStaticObject(pm);
      lod0Group.add(pm);
    }
    if (tpl.yellowPlateGeo) {
      const ypm = new THREE.Mesh(tpl.yellowPlateGeo, assets.yellowPlateMat);
      freezeStaticObject(ypm);
      lod0Group.add(ypm);
    }
    if (tpl.policeLimeGeo) {
      const plm = new THREE.Mesh(tpl.policeLimeGeo, assets.policeLimeMat);
      freezeStaticObject(plm);
      lod0Group.add(plm);
    }
    if (tpl.policeNavyGeo) {
      const pnm = new THREE.Mesh(tpl.policeNavyGeo, assets.policeNavyMat);
      freezeStaticObject(pnm);
      lod0Group.add(pnm);
    }
    if (tpl.policeUnitDecalGeo) {
      const pum = new THREE.Mesh(tpl.policeUnitDecalGeo, assets.policeUnitDecalMat);
      freezeStaticObject(pum);
      lod0Group.add(pum);
    }
    if (tpl.busSideRightGeo) {
      const bsr = new THREE.Mesh(tpl.busSideRightGeo, assets.busSideRightMat);
      freezeStaticObject(bsr);
      lod0Group.add(bsr);
    }
    if (tpl.busSideLeftGeo) {
      const bsl = new THREE.Mesh(tpl.busSideLeftGeo, assets.busSideLeftMat);
      freezeStaticObject(bsl);
      lod0Group.add(bsl);
    }
    if (tpl.busFrontBannerGeo) {
      const bfb = new THREE.Mesh(tpl.busFrontBannerGeo, assets.busFrontBannerMat);
      freezeStaticObject(bfb);
      lod0Group.add(bfb);
    }
    if (tpl.busFrontNoseGeo) {
      const bfn = new THREE.Mesh(tpl.busFrontNoseGeo, assets.busFrontNoseMat);
      freezeStaticObject(bfn);
      lod0Group.add(bfn);
    }
    if (tpl.busRearDecalGeo) {
      const brd = new THREE.Mesh(tpl.busRearDecalGeo, assets.busRearDecalMat);
      freezeStaticObject(brd);
      lod0Group.add(brd);
    }
    if (tpl.busAmberLightGeo) {
      const bal = new THREE.Mesh(tpl.busAmberLightGeo, assets.busAmberLightMat);
      freezeStaticObject(bal);
      lod0Group.add(bal);
    }
    if (tpl.busReverseLightGeo) {
      const brl = new THREE.Mesh(tpl.busReverseLightGeo, assets.busReverseLightMat);
      freezeStaticObject(brl);
      lod0Group.add(brl);
    }
    if (tpl.busRedAccentGeo) {
      const bra = new THREE.Mesh(tpl.busRedAccentGeo, assets.busRedAccentMat);
      freezeStaticObject(bra);
      lod0Group.add(bra);
    }
    if (tpl.busPlateGeo) {
      const bpl = new THREE.Mesh(tpl.busPlateGeo, assets.busPlateMat);
      freezeStaticObject(bpl);
      lod0Group.add(bpl);
    }
    if (tpl.wolverineRearBadgeGeo) {
      const wrb = new THREE.Mesh(tpl.wolverineRearBadgeGeo, assets.wolverineRearBadgeMat);
      freezeStaticObject(wrb);
      lod0Group.add(wrb);
    }
    if (tpl.wolverinePlateGeo) {
      const wpl = new THREE.Mesh(tpl.wolverinePlateGeo, assets.wolverinePlateMat);
      freezeStaticObject(wpl);
      lod0Group.add(wpl);
    }
    if (tpl.memeoRearBadgeGeo) {
      const mrb = new THREE.Mesh(tpl.memeoRearBadgeGeo, assets.memeoRearBadgeMat);
      freezeStaticObject(mrb);
      lod0Group.add(mrb);
    }
    if (tpl.memeoPlateGeo) {
      const mpl = new THREE.Mesh(tpl.memeoPlateGeo, assets.memeoPlateMat);
      freezeStaticObject(mpl);
      lod0Group.add(mpl);
    }
    if (tpl.memeoBowtieGeo) {
      const mbw = new THREE.Mesh(tpl.memeoBowtieGeo, assets.memeoGoldMat);
      freezeStaticObject(mbw);
      lod0Group.add(mbw);
    }
    if (tpl.salantoFrontEmblemGeo) {
      const sfe = new THREE.Mesh(tpl.salantoFrontEmblemGeo, assets.salantoFrontEmblemMat);
      freezeStaticObject(sfe);
      lod0Group.add(sfe);
    }
    if (tpl.salantoPlateGeo) {
      const spl = new THREE.Mesh(tpl.salantoPlateGeo, assets.salantoPlateMat);
      freezeStaticObject(spl);
      lod0Group.add(spl);
    }
    if (tpl.extraBandGeo) {
      const bandMat =
        v.kind === 'police'
          ? assets.policeCheckerMat
          : getCachedAccentMat(assets, v.accentColor, 0.35);
      const em = new THREE.Mesh(tpl.extraBandGeo, bandMat);
      freezeStaticObject(em);
      lod0Group.add(em);
      if (v.kind !== 'police') {
        accentMeshes.push(em);
      }
    }
    if (tpl.extraTireGeo) {
      const etm = new THREE.Mesh(tpl.extraTireGeo, assets.tireMat);
      freezeStaticObject(etm);
      if (v.kind === 'suv' && trunkPivot) {
        trunkPivot.add(etm);
      } else {
        lod0Group.add(etm);
      }
    }
    if (tpl.sirenRedGeo && tpl.sirenBlueGeo) {
      sirenRedMat = new THREE.MeshStandardMaterial({
        color: 0xef4444,
        emissive: 0xef4444,
        emissiveIntensity: 0.2,
        roughness: 0.15,
      });
      sirenBlueMat = new THREE.MeshStandardMaterial({
        color: 0x3b82f6,
        emissive: 0x3b82f6,
        emissiveIntensity: 0.2,
        roughness: 0.15,
      });
      const sRed = new THREE.Mesh(tpl.sirenRedGeo, sirenRedMat);
      const sBlue = new THREE.Mesh(tpl.sirenBlueGeo, sirenBlueMat);
      freezeStaticObject(sRed);
      freezeStaticObject(sBlue);
      lod0Group.add(sRed, sBlue);
    }

    // Independent 4-wheel hubs parented to wheelsGroup (sibling of chassisPivot):
    // wheels track exact surface elevation & never inherit chassis pitch/roll/heave!
    const wheelScale = wheelRadius / 0.36;
    for (let i = 0; i < spec.wheels.length; i++) {
      const wm = spec.wheels[i];
      const hub = new THREE.Group();
      hub.position.set(wm.x, wm.radius, wm.z);
      const wGroup = makeWheelAssembly(assets, false, isSoftwareGl, shadowCasts, wheelScale);
      const strut = new THREE.Mesh(assets.strutGeo, assets.darkTrimMat);
      strut.position.set(0, 0.19, wm.z > 0 ? -0.10 : 0.10);
      freezeStaticObject(strut);
      hub.add(wGroup, strut);
      wheelsGroup.add(hub);
      wheelHubs.push(hub);
      wheels.push(wGroup);
      if (wm.steers) {
        frontSteerPivots.push(hub);
      }
    }
  }

  freezeStaticObject(lod0Group);
  freezeStaticObject(lod1Group);
  npcDriverSilhouette.visible = v.occupiedBy === 'npc';
  if (npcPassengerSilhouette) {
    npcPassengerSilhouette.visible =
      v.occupiedBy === 'npc' &&
      (v.policeCrewCount ?? 2) >= 2 &&
      (v.policePassengerPresent ?? true);
  }

  return {
    kind: v.kind,
    root,
    chassisPivot,
    wheelsGroup,
    wheelHubs,
    motoForkPivot,
    lod0Group,
    lod1Group,
    lod2Mesh,
    shadowMesh,
    shadowCasts,
    driverSeatAnchor,
    driverDoorPivot,
    rightDoorPivot,
    passengerSeatAnchor,
    npcDriverSilhouette,
    npcPassengerSilhouette,
    steeringWheel,
    hoodPivot,
    trunkPivot,
    hoodIntactMesh,
    hoodDamagedMesh,
    trunkIntactMesh,
    trunkDamagedMesh,
    leftDoorIntactMesh,
    leftDoorDamagedMesh,
    leftDoorTrimIntactMesh,
    leftDoorTrimDamagedMesh,
    leftDoorBandIntactMesh,
    leftDoorBandDamagedMesh,
    rightDoorIntactMesh,
    rightDoorDamagedMesh,
    rightDoorTrimIntactMesh,
    rightDoorTrimDamagedMesh,
    rightDoorBandIntactMesh,
    rightDoorBandDamagedMesh,
    leftDoorDecalIntactMesh,
    leftDoorDecalDamagedMesh,
    rightDoorDecalIntactMesh,
    rightDoorDecalDamagedMesh,
    wheels,
    frontSteerPivots,
    wheelRadius,
    bodyMat,
    glassMat,
    frontGlassMesh,
    rearGlassMesh,
    rightGlassMesh,
    leftQuarterGlassMesh,
    doorGlassMesh,
    brokenFrontGlassMesh,
    brokenRearGlassMesh,
    brokenRightGlassMesh,
    brokenLeftQuarterGlassMesh,
    brokenDoorGlassMesh,
    lastBrokenWindowMask: 0,
    headlightLenses,
    taillightMat,
    sirenRedMat,
    sirenBlueMat,
    accentMeshes,
    baseColor,
    lastDamageKey: -1,
    lastEmissiveState: -1,
    lastTaillightState: -1,
    lastSirenState: -1,
    tailSmoothIntensity: 0,
    stoppedNpcHold: 0,
    lastLightsActive: false,
    lastLod: 0,
    lastCastShadow: !isSoftwareGl,
  };
}

export function setVehicleLodAndShadow(
  rig: VehicleRig,
  lod: 0 | 1 | 2,
  castShadow: boolean
): void {
  if (rig.lastLod !== lod) {
    rig.lastLod = lod;
    rig.lod0Group.visible = lod === 0;
    rig.wheelsGroup.visible = lod === 0;
    rig.lod1Group.visible = lod === 1;
    rig.lod2Mesh.visible = lod === 2;
    rig.shadowMesh.visible = lod === 0;
  }
  const effectiveCast = lod === 0 && castShadow;
  if (rig.lastCastShadow !== effectiveCast) {
    rig.lastCastShadow = effectiveCast;
    for (let i = 0; i < rig.shadowCasts.length; i++) {
      rig.shadowCasts[i].castShadow = effectiveCast;
    }
  }
}

const _wreckTint = new THREE.Color('#27272a');
const _explodedTint = new THREE.Color('#141416');

export function updateVehicleDamageVisuals(rig: VehicleRig, v: Vehicle): void {
  // Continuously update hinged hood & trunk physical angles at 0 allocation
  if (rig.hoodPivot) {
    rig.hoodPivot.rotation.z =
      v.hoodDamaged || v.hoodUnlatched || (v.hoodAngle ?? 0) > 0.001
        ? (v.hoodAngle ?? (v.hoodDamaged ? 0.09 : 0))
        : 0;
  }
  if (rig.trunkPivot) {
    const trunkMag =
      v.trunkDamaged || v.trunkUnlatched || (v.trunkAngle ?? 0) > 0.001
        ? (v.trunkAngle ?? (v.trunkDamaged ? 0.1 : 0))
        : 0;
    // Bottom-hinged pickup tailgate swings outward/downward (+Z rotation) instead of upward like a sedan decklid
    rig.trunkPivot.rotation.z = rig.kind === 'police' ? trunkMag : -trunkMag;
  }

  const stateTag = v.exploded ? 2 : v.onFire ? 1 : 0;
  const panelMask =
    (v.hoodDamaged ? 1 : 0) |
    (v.trunkDamaged ? 2 : 0) |
    (v.leftDoorDamaged ? 4 : 0) |
    (v.rightDoorDamaged ? 8 : 0);
  const dmgKey =
    panelMask * 100000000 +
    stateTag * 10000000 +
    Math.round(v.hp) * 10000 +
    Math.round((v.frontDamage + v.rearDamage + v.sideDamage) * 100);
  if (rig.lastDamageKey === dmgKey) return;
  rig.lastDamageKey = dmgKey;

  const mirrorGlossUniform = rig.bodyMat.userData.mirrorGlossUniform as { value: number } | undefined;
  if (mirrorGlossUniform) {
    mirrorGlossUniform.value = computeDamagedMirrorGloss(v.kind, v.hp, v.maxHp, Boolean(v.exploded));
  }
  if (v.exploded) {
    rig.bodyMat.color.copy(_explodedTint);
    rig.glassMat.roughness = 0.65;
    rig.glassMat.opacity = 0.55;
  } else {
    const dmgRatio = 1 - Math.max(0, v.hp) / Math.max(1, v.maxHp);
    rig.bodyMat.color.copy(rig.baseColor).lerp(_wreckTint, dmgRatio * 0.72);
    const frontGlassDmg = !isMotoKind(v.kind) && !v.hoodDamaged ? 0 : v.frontDamage;
    const sideGlassDmg =
      !isMotoKind(v.kind) && !v.leftDoorDamaged && !v.rightDoorDamaged ? 0 : v.sideDamage;
    rig.glassMat.roughness = 0.08 + Math.min(0.45, (frontGlassDmg + sideGlassDmg) * 0.25);
    rig.glassMat.opacity = 0.28 + Math.min(0.28, (frontGlassDmg + sideGlassDmg) * 0.22);
  }

  const hoodDmg = (panelMask & 1) !== 0;
  const trunkDmg = (panelMask & 2) !== 0;
  const leftDmg = (panelMask & 4) !== 0;
  const rightDmg = (panelMask & 8) !== 0;

  if (rig.hoodIntactMesh) rig.hoodIntactMesh.visible = !hoodDmg;
  if (rig.hoodDamagedMesh) rig.hoodDamagedMesh.visible = hoodDmg;

  if (rig.trunkIntactMesh) rig.trunkIntactMesh.visible = !trunkDmg;
  if (rig.trunkDamagedMesh) rig.trunkDamagedMesh.visible = trunkDmg;

  if (rig.leftDoorIntactMesh) rig.leftDoorIntactMesh.visible = !leftDmg;
  if (rig.leftDoorDamagedMesh) rig.leftDoorDamagedMesh.visible = leftDmg;
  if (rig.leftDoorTrimIntactMesh) rig.leftDoorTrimIntactMesh.visible = !leftDmg;
  if (rig.leftDoorTrimDamagedMesh) rig.leftDoorTrimDamagedMesh.visible = leftDmg;
  if (rig.leftDoorBandIntactMesh) rig.leftDoorBandIntactMesh.visible = !leftDmg;
  if (rig.leftDoorBandDamagedMesh) rig.leftDoorBandDamagedMesh.visible = leftDmg;
  if (rig.leftDoorDecalIntactMesh) rig.leftDoorDecalIntactMesh.visible = !leftDmg;
  if (rig.leftDoorDecalDamagedMesh) rig.leftDoorDecalDamagedMesh.visible = leftDmg;

  if (rig.rightDoorIntactMesh) rig.rightDoorIntactMesh.visible = !rightDmg;
  if (rig.rightDoorDamagedMesh) rig.rightDoorDamagedMesh.visible = rightDmg;
  if (rig.rightDoorTrimIntactMesh) rig.rightDoorTrimIntactMesh.visible = !rightDmg;
  if (rig.rightDoorTrimDamagedMesh) rig.rightDoorTrimDamagedMesh.visible = rightDmg;
  if (rig.rightDoorBandIntactMesh) rig.rightDoorBandIntactMesh.visible = !rightDmg;
  if (rig.rightDoorBandDamagedMesh) rig.rightDoorBandDamagedMesh.visible = rightDmg;
  if (rig.rightDoorDecalIntactMesh) rig.rightDoorDecalIntactMesh.visible = !rightDmg;
  if (rig.rightDoorDecalDamagedMesh) rig.rightDoorDecalDamagedMesh.visible = rightDmg;
}

export function updateVehicleWindowVisuals(rig: VehicleRig, v: Vehicle): void {
  const bw = v.brokenWindows;
  const mask =
    (bw?.front ? 1 : 0) |
    (bw?.rear ? 2 : 0) |
    (bw?.left ? 4 : 0) |
    (bw?.right ? 8 : 0);
  if (rig.lastBrokenWindowMask === mask) return;
  rig.lastBrokenWindowMask = mask;

  const frontBroken = (mask & 1) !== 0;
  const rearBroken = (mask & 2) !== 0;
  const leftBroken = (mask & 4) !== 0;
  const rightBroken = (mask & 8) !== 0;

  if (rig.frontGlassMesh) rig.frontGlassMesh.visible = !frontBroken;
  if (rig.brokenFrontGlassMesh) rig.brokenFrontGlassMesh.visible = frontBroken;

  if (rig.rearGlassMesh) rig.rearGlassMesh.visible = !rearBroken;
  if (rig.brokenRearGlassMesh) rig.brokenRearGlassMesh.visible = rearBroken;

  if (rig.rightGlassMesh) rig.rightGlassMesh.visible = !rightBroken;
  if (rig.brokenRightGlassMesh) rig.brokenRightGlassMesh.visible = rightBroken;

  if (rig.leftQuarterGlassMesh) rig.leftQuarterGlassMesh.visible = !leftBroken;
  if (rig.brokenLeftQuarterGlassMesh) rig.brokenLeftQuarterGlassMesh.visible = leftBroken;

  if (rig.doorGlassMesh) rig.doorGlassMesh.visible = !leftBroken;
  if (rig.brokenDoorGlassMesh) rig.brokenDoorGlassMesh.visible = leftBroken;
}

export function createCharacterGroup(opts: {
  shirtColor: string;
  hairColor: string;
  isPlayer?: boolean;
  isPolice?: boolean;
  isSoftwareGl?: boolean;
}): CharacterRig {
  const assets = getSharedAssets();
  const root = new THREE.Group();
  root.scale.setScalar(ENTITY_SCALE);
  const castShadow = !opts.isSoftwareGl;

  const {
    bodyPivot,
    headPivot,
    lod1Group,
    shadowCasts,
    legL,
    legR,
    kneeL,
    kneeR,
    ankleL,
    ankleR,
    armL,
    armR,
    elbowL,
    elbowR,
    hairMesh,
    shirtMat,
    policeCapGroup,
    policeHelmetGroup,
  } = buildRemodeledCharacterParts({
    root,
    shirtColor: opts.shirtColor,
    hairColor: opts.hairColor,
    isPlayer: Boolean(opts.isPlayer),
    isPolice: Boolean(opts.isPolice),
    castShadow,
  });

  let pistolGroup: THREE.Group | null = null;
  let muzzleFlashMesh: THREE.Mesh | null = null;
  let molotovGroup: THREE.Group | null = null;
  let molotovFlameMesh: THREE.Mesh | null = null;
  let grenadeGroup: THREE.Group | null = null;
  let binocularsGroup: THREE.Group | null = null;
  if (opts.isPlayer || opts.isPolice) {
    pistolGroup = new THREE.Group();
    // Attached to armR hand; armR rotated +PI/2 around Z aligns -Y -> forward (+X) and +X -> up (+Y)
    pistolGroup.position.set(0.03, -0.25, 0);
    pistolGroup.scale.set(1.22, 1.22, 1.22);

    const metalMesh = new THREE.Mesh(assets.pistolMetalGeo, assets.pistolGunMat);
    freezeStaticObject(metalMesh);
    const gripMesh = new THREE.Mesh(assets.pistolGripGeo, assets.pistolGripMat);
    gripMesh.position.set(-0.045, 0.01, 0);
    freezeStaticObject(gripMesh);

    muzzleFlashMesh = new THREE.Mesh(assets.pistolFlashGeo, assets.pistolFlashMat);
    muzzleFlashMesh.scale.set(0.7, 1.5, 0.7);
    muzzleFlashMesh.position.set(0.024, -0.34, 0);
    muzzleFlashMesh.visible = false;

    pistolGroup.add(metalMesh, gripMesh, muzzleFlashMesh);
    pistolGroup.visible = false;
    elbowR.add(pistolGroup);
  }

  if (opts.isPlayer) {
    molotovGroup = new THREE.Group();
    molotovGroup.position.set(0.055, -0.24, 0);
    molotovGroup.rotation.set(0, 0, -0.78);

    const glassMesh = new THREE.Mesh(assets.molotovBodyGeo, assets.molotovGlassMat);
    freezeStaticObject(glassMesh);
    const clothMesh = new THREE.Mesh(assets.molotovClothGeo, assets.molotovClothMat);
    clothMesh.position.set(0, 0.21, 0);
    clothMesh.rotation.z = 0.25;
    freezeStaticObject(clothMesh);

    molotovFlameMesh = new THREE.Mesh(assets.molotovFlameGeo, assets.molotovFlameMat);
    molotovFlameMesh.position.set(0.01, 0.24, 0);

    molotovGroup.add(glassMesh, clothMesh, molotovFlameMesh);
    molotovGroup.visible = false;
    elbowR.add(molotovGroup);

    grenadeGroup = new THREE.Group();
    grenadeGroup.position.set(0.05, -0.24, 0);
    grenadeGroup.rotation.set(0, 0, -0.78);
    grenadeGroup.scale.set(1.25, 1.25, 1.25);

    const grenadeBodyMesh = new THREE.Mesh(assets.grenadeBodyGeo, assets.grenadeOliveMat);
    freezeStaticObject(grenadeBodyMesh);
    const grenadeFuseMesh = new THREE.Mesh(assets.grenadeFuseGeo, assets.grenadeMetalMat);
    freezeStaticObject(grenadeFuseMesh);

    grenadeGroup.add(grenadeBodyMesh, grenadeFuseMesh);
    grenadeGroup.visible = false;
    elbowR.add(grenadeGroup);

    binocularsGroup = new THREE.Group();
    binocularsGroup.position.set(0.02, -0.24, -0.05);
    const binoBodyMat = new THREE.MeshStandardMaterial({
      color: 0x1e2530,
      roughness: 0.72,
      metalness: 0.2,
    });
    const binoLensMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0c4a6e,
      emissiveIntensity: 0.35,
      roughness: 0.12,
      metalness: 0.85,
    });
    const barrelGeo = new THREE.CylinderGeometry(0.031, 0.024, 0.135, 10);
    barrelGeo.rotateZ(Math.PI * 0.5);
    const barrelL = new THREE.Mesh(barrelGeo, binoBodyMat);
    barrelL.position.set(0, 0, -0.048);
    const barrelR = new THREE.Mesh(barrelGeo, binoBodyMat);
    barrelR.position.set(0, 0, 0.048);
    const bridgeGeo = new THREE.BoxGeometry(0.068, 0.026, 0.056);
    const bridge = new THREE.Mesh(bridgeGeo, binoBodyMat);
    bridge.position.set(-0.008, 0.004, 0);
    const wheelGeo = new THREE.CylinderGeometry(0.015, 0.015, 0.026, 8);
    wheelGeo.rotateZ(Math.PI * 0.5);
    const focusWheel = new THREE.Mesh(wheelGeo, binoBodyMat);
    focusWheel.position.set(-0.008, 0.022, 0);
    const lensGeo = new THREE.CylinderGeometry(0.026, 0.026, 0.008, 10);
    lensGeo.rotateZ(Math.PI * 0.5);
    const lensL = new THREE.Mesh(lensGeo, binoLensMat);
    lensL.position.set(0.066, 0, -0.048);
    const lensR = new THREE.Mesh(lensGeo, binoLensMat);
    lensR.position.set(0.066, 0, 0.048);
    freezeStaticObject(barrelL);
    freezeStaticObject(barrelR);
    freezeStaticObject(bridge);
    freezeStaticObject(focusWheel);
    freezeStaticObject(lensL);
    freezeStaticObject(lensR);
    binocularsGroup.add(barrelL, barrelR, bridge, focusWheel, lensL, lensR);
    binocularsGroup.visible = false;
    elbowR.add(binocularsGroup);
  }

  // Brushed-steel handcuffs rendered behind the player's lower back during arrest cuffing
  let handcuffsGroup: THREE.Group | null = null;
  if (opts.isPlayer) {
    handcuffsGroup = new THREE.Group();
    handcuffsGroup.position.set(-0.24, 0.72, 0);
    const cuffMat = new THREE.MeshStandardMaterial({
      color: 0xd4d4d8,
      metalness: 0.92,
      roughness: 0.22,
    });
    const ringGeo = new THREE.TorusGeometry(0.055, 0.013, 8, 16);
    const ringL = new THREE.Mesh(ringGeo, cuffMat);
    ringL.position.set(0, 0, -0.068);
    ringL.rotation.set(0, Math.PI * 0.5, 0.28);
    const ringR = new THREE.Mesh(ringGeo, cuffMat);
    ringR.position.set(0, 0, 0.068);
    ringR.rotation.set(0, Math.PI * 0.5, -0.28);
    const chainGeo = new THREE.CylinderGeometry(0.009, 0.009, 0.065, 8);
    const chain = new THREE.Mesh(chainGeo, cuffMat);
    chain.rotation.x = Math.PI * 0.5;
    freezeStaticObject(ringL);
    freezeStaticObject(ringR);
    freezeStaticObject(chain);
    handcuffsGroup.add(ringL, ringR, chain);
    handcuffsGroup.visible = false;
    bodyPivot.add(handcuffsGroup);
  }

  return {
    isPolice: Boolean(opts.isPolice),
    root,
    bodyPivot,
    headPivot,
    lod1Group,
    shadowCasts,
    legL,
    legR,
    kneeL,
    kneeR,
    ankleL,
    ankleR,
    armL,
    armR,
    elbowL,
    elbowR,
    hairMesh,
    shirtMat,
    lastEmissiveActive: false,
    lastLod: 0,
    lastCastShadow: castShadow,
    pistolGroup,
    muzzleFlashMesh,
    molotovGroup,
    molotovFlameMesh,
    grenadeGroup,
    binocularsGroup,
    handcuffsGroup,
    policeCapGroup,
    policeHelmetGroup,
  };
}

export function setCharacterLodAndShadow(
  rig: CharacterRig,
  lod: 0 | 1,
  castShadow: boolean
): void {
  if (rig.lastLod !== lod) {
    rig.lastLod = lod;
    rig.bodyPivot.visible = lod === 0;
    rig.lod1Group.visible = lod === 1;
  }
  const effectiveCast = lod === 0 && castShadow;
  if (rig.lastCastShadow !== effectiveCast) {
    rig.lastCastShadow = effectiveCast;
    for (let i = 0; i < rig.shadowCasts.length; i++) {
      rig.shadowCasts[i].castShadow = effectiveCast;
    }
  }
}

/**
 * Pose character cleanly seated on a motorcycle or behind a car steering wheel,
 * optionally aiming a sidearm out the window/side during drive-by shooting.
 */
export interface MotoRiderPose {
  leanRad: number;
  tuck01: number;
  wheelie01: number;
  stoppie01: number;
  speed: number;
  reversing: boolean;
  reversePaddlePhase: number;
}

export function applyCharacterSeatedPose(
  rig: CharacterRig,
  vehicleKind: VehicleKind,
  steerAngle: number,
  driveBy?: {
    hasPistol: boolean;
    isAiming: boolean;
    aimYawLocal: number;
    aimPitch: number;
    torsoYaw?: number;
    armYaw?: number;
    headYaw?: number;
    headPitch?: number;
    recoil01: number;
    muzzleFlashActive: boolean;
  },
  motoPose?: MotoRiderPose
): void {
  rig.root.position.set(0, 0, 0);
  rig.root.rotation.set(0, 0, 0);

  const showGun = Boolean(driveBy?.hasPistol && (driveBy.isAiming || driveBy.recoil01 > 0.02));
  if (rig.pistolGroup) rig.pistolGroup.visible = showGun;
  if (rig.molotovGroup) rig.molotovGroup.visible = false;
  if (rig.grenadeGroup) rig.grenadeGroup.visible = false;
  if (rig.binocularsGroup) rig.binocularsGroup.visible = false;
  if (rig.muzzleFlashMesh) {
    rig.muzzleFlashMesh.visible = showGun && Boolean(driveBy?.muzzleFlashActive);
    if (rig.muzzleFlashMesh.visible) {
      rig.muzzleFlashMesh.rotation.y += 0.7;
    }
  }

  rig.elbowL.rotation.set(0, 0, 0);
  rig.elbowR.rotation.set(0, 0, 0);
  rig.kneeL.rotation.set(0, 0, 0);
  rig.kneeR.rotation.set(0, 0, 0);

  const fallbackTorsoYaw = showGun && driveBy ? Math.max(-0.55, Math.min(0.55, driveBy.aimYawLocal * 0.3)) : 0;
  const torsoYaw = showGun && driveBy ? (driveBy.torsoYaw ?? fallbackTorsoYaw) : 0;
  const armYaw = showGun && driveBy ? (driveBy.armYaw ?? (driveBy.aimYawLocal - torsoYaw)) : 0;
  const pitchClamped = showGun && driveBy ? Math.max(-0.82, Math.min(0.82, driveBy.aimPitch)) : 0;
  const kick = showGun && driveBy ? driveBy.recoil01 * 0.28 : 0;

  if (vehicleKind === 'moto') {
    const leanRad = motoPose?.leanRad ?? 0;
    const tuck01 = motoPose?.tuck01 ?? 0;
    const wheelie01 = motoPose?.wheelie01 ?? 0;
    const stoppie01 = motoPose?.stoppie01 ?? 0;
    const speed = motoPose?.speed ?? 5;
    const reversing = motoPose?.reversing ?? false;
    const revPhase = motoPose?.reversePaddlePhase ?? 0;

    // Rider hangs slightly into the turn, tucks low over the tank at speed, and leans back during wheelies
    const riderLeanX = Math.max(-0.18, Math.min(0.18, leanRad * 0.24));
    const riderPitchZ = -0.26 - tuck01 * 0.34 + wheelie01 * 0.28 - stoppie01 * 0.14;
    const seatDropY = -0.56 - tuck01 * 0.065 + wheelie01 * 0.03;
    rig.bodyPivot.position.set(0, seatDropY, 0);
    rig.bodyPivot.rotation.set(riderLeanX, torsoYaw, riderPitchZ);

    if (showGun && driveBy) {
      const hYaw = driveBy.headYaw ?? Math.max(-0.78, Math.min(0.78, armYaw * 0.85));
      const hPitch = driveBy.headPitch ?? Math.max(-0.58, Math.min(0.58, -pitchClamped * 0.68));
      rig.headPivot.rotation.set(0, hYaw, hPitch);
    } else {
      // Look smoothly into the corner and tilt chin up when tucked low
      const lookYaw = Math.max(-0.26, Math.min(0.26, -leanRad * 0.28));
      const lookPitch = tuck01 * 0.34 - wheelie01 * 0.2 + stoppie01 * 0.12;
      rig.headPivot.rotation.set(-riderLeanX * 0.45, lookYaw, lookPitch);
    }

    rig.legL.position.z = -0.22;
    rig.legR.position.z = 0.22;

    if (reversing && speed < -0.2) {
      // Slow GTA SA foot-paddle backward
      const stride = Math.sin(revPhase);
      rig.legL.rotation.set(-0.34, 0, 0.24 + stride * 0.26);
      rig.legR.rotation.set(0.34, 0, 0.24 - stride * 0.26);
      rig.kneeL.rotation.set(0, 0, -0.32 - Math.max(0, -stride) * 0.22);
      rig.kneeR.rotation.set(0, 0, -0.32 - Math.max(0, stride) * 0.22);
    } else {
      // At a standstill, plant left boot down on asphalt; lift onto pegs once moving
      const pegsBlend = Math.max(0, Math.min(1, (Math.abs(speed) - 0.35) / 1.8));
      const kneeSplayL = -0.32 + pegsBlend * 0.1 - Math.max(0, -leanRad) * 0.18;
      const kneeSplayR = 0.32 - pegsBlend * 0.1 + Math.max(0, leanRad) * 0.18;
      rig.legL.rotation.set(kneeSplayL, 0, 0.22 + pegsBlend * 0.56);
      rig.legR.rotation.set(kneeSplayR, 0, 0.68 + pegsBlend * 0.1);
      rig.kneeL.rotation.set(0, 0, -0.28 - pegsBlend * 0.62);
      rig.kneeR.rotation.set(0, 0, -0.78 - pegsBlend * 0.12);
    }

    const armCompPitch = tuck01 * 0.32 - wheelie01 * 0.22 + stoppie01 * 0.12;
    rig.armL.rotation.set(0.12, 0, 1.15 - steerAngle * 0.42 + armCompPitch);
    rig.elbowL.rotation.set(0, 0, tuck01 * 0.28);
    if (showGun && driveBy) {
      rig.armR.rotation.set(0, armYaw, Math.PI * 0.5 - pitchClamped + kick);
    } else {
      rig.armR.rotation.set(-0.12, 0, 1.15 + steerAngle * 0.42 + armCompPitch);
      rig.elbowR.rotation.set(0, 0, tuck01 * 0.28);
    }
  } else {
    if (showGun && driveBy) {
      const hYaw = driveBy.headYaw ?? Math.max(-0.78, Math.min(0.78, armYaw * 0.85));
      const hPitch = driveBy.headPitch ?? Math.max(-0.58, Math.min(0.58, -pitchClamped * 0.68));
      rig.headPivot.rotation.set(0, hYaw, hPitch);
    } else {
      rig.headPivot.rotation.set(0, 0, 0);
    }
    rig.bodyPivot.position.set(0, -0.62, 0);
    rig.bodyPivot.rotation.set(0, torsoYaw, 0.06);
    rig.legL.position.z = -0.12;
    rig.legR.position.z = 0.12;
    rig.legL.rotation.set(0, 0, 1.25);
    rig.legR.rotation.set(0, 0, 1.25);
    rig.armL.rotation.set(0.1, 0, 1.05 - steerAngle * 0.45);
    if (showGun && driveBy) {
      rig.armR.rotation.set(0, armYaw, Math.PI * 0.5 - pitchClamped + kick);
    } else {
      rig.armR.rotation.set(-0.1, 0, 1.05 + steerAngle * 0.45);
    }
  }
}

export function resetCharacterStandingPose(rig: CharacterRig): void {
  rig.bodyPivot.position.set(0, 0, 0);
  rig.bodyPivot.rotation.set(0, 0, 0);
  rig.headPivot.rotation.set(0, 0, 0);
  rig.legL.position.set(0, 0.62, -0.12);
  rig.legR.position.set(0, 0.62, 0.12);
  rig.legL.rotation.set(0, 0, 0);
  rig.legR.rotation.set(0, 0, 0);
  rig.kneeL.rotation.set(0, 0, 0);
  rig.kneeR.rotation.set(0, 0, 0);
  if (rig.ankleL) rig.ankleL.rotation.set(0, 0, 0);
  if (rig.ankleR) rig.ankleR.rotation.set(0, 0, 0);
  rig.armL.position.set(0, 1.18, -0.29);
  rig.armR.position.set(0, 1.18, 0.29);
  rig.armL.rotation.set(0, 0, 0);
  rig.armR.rotation.set(0, 0, 0);
  rig.elbowL.rotation.set(0, 0, 0);
  rig.elbowR.rotation.set(0, 0, 0);
  if (rig.pistolGroup) rig.pistolGroup.visible = false;
  if (rig.muzzleFlashMesh) rig.muzzleFlashMesh.visible = false;
  if (rig.molotovGroup) rig.molotovGroup.visible = false;
  if (rig.grenadeGroup) rig.grenadeGroup.visible = false;
  if (rig.binocularsGroup) rig.binocularsGroup.visible = false;
}

export function applyCharacterRunPose(
  rig: CharacterRig,
  walkPhase: number,
  movingRatio: number,
  runBlend: number,
  jumpY: number,
  punchRatio = 0,
  jumpPoseInput?: CharacterJumpPoseInput,
  dynamics?: LocomotionDynamicsState,
  locomotionHint?: CharacterLocomotionHint,
  aimStrafeFwd?: number,
  aimStrafeRight?: number,
  jumpDynamics?: JumpDynamicsState
): void {
  rig.bodyPivot.position.x = 0;
  rig.bodyPivot.position.z = 0;
  if (rig.ankleL) rig.ankleL.rotation.set(0, 0, 0);
  if (rig.ankleR) rig.ankleR.rotation.set(0, 0, 0);
  const inAir = jumpY > 0.05 || (jumpPoseInput !== undefined && jumpPoseInput.verticalVel > 0.6 && jumpY > 0.01);
  const windup01 = jumpPoseInput?.windup01 ?? 0;
  const inWindup = !inAir && windup01 > 0.001;
  const landRecover = jumpPoseInput ? jumpPoseInput.landRecover01 : 0;
  const dynWindupBlend =
    jumpDynamics && jumpDynamics.initialized
      ? jumpDynamics.windupBlend01
      : inWindup
        ? jumpPoseInput?.mode === 'standing'
          ? 1
          : Math.min(1, windup01 / 0.26)
        : 0;
  const dynAirBlend = jumpDynamics && jumpDynamics.initialized ? jumpDynamics.airBlend01 : inAir ? 1 : 0;
  const dynLandBlend = jumpDynamics && jumpDynamics.initialized ? jumpDynamics.landBlend01 : landRecover;
  const jumpBlendW = inAir
    ? Math.max(0, Math.min(1, dynAirBlend))
    : inWindup
      ? Math.max(0, Math.min(1, dynWindupBlend))
      : Math.max(0, Math.min(1, dynLandBlend));

  if (inAir || inWindup || landRecover > 0.01 || jumpBlendW > 0.008) {
    const jp = computeCharacterJumpPoseInPlace(
      jumpPoseInput ?? {
        verticalVel: 0,
        verticalY: jumpY,
        speed: movingRatio * 6.5,
        leadSide: -1,
        landRecover01: 0,
        landImpact: 0,
      },
      _jumpPoseScratch
    );
    applyJumpDynamicsToPose(jp, jumpDynamics);

    if (jumpBlendW >= 0.996 && inAir) {
      rig.bodyPivot.position.y = jp.bodyPosY;
      rig.bodyPivot.rotation.set(jp.bodyRotX, jp.bodyRotY, jp.bodyRotZ);
      rig.headPivot.rotation.set(jp.headRotX, jp.headRotY, jp.headRotZ);
      rig.legL.rotation.set(jp.legLRotX, 0, jp.legLRotZ);
      rig.legR.rotation.set(jp.legRRotX, 0, jp.legRRotZ);
      rig.kneeL.rotation.set(jp.kneeLRotX, 0, jp.kneeLRotZ);
      rig.kneeR.rotation.set(jp.kneeRRotX, 0, jp.kneeRRotZ);
      rig.armL.rotation.set(jp.armLRotX, 0, jp.armLRotZ);
      rig.elbowL.rotation.set(0, jp.elbowLRotY, jp.elbowLRotZ);
      if (punchRatio > 0.05) {
        rig.bodyPivot.rotation.y = 0.34 * punchRatio;
        rig.armR.rotation.set(0, -0.15 * punchRatio, Math.PI * 0.54);
        rig.elbowR.rotation.set(0, 0, 0.15);
      } else {
        rig.armR.rotation.set(jp.armRRotX, 0, jp.armRRotZ);
        rig.elbowR.rotation.set(0, jp.elbowRRotY, jp.elbowRRotZ);
      }
      return;
    }

    // Smooth blend between live walk/jog/run gait and takeoff/air/landing crouch pose
    const gp = computeCharacterLocomotionPoseInPlace(
      walkPhase,
      movingRatio,
      runBlend,
      locomotionHint,
      _runPoseScratch
    );
    applyLocomotionDynamicsToPose(gp, dynamics);
    const w = jumpBlendW;
    const k = 1 - w;
    const gpRotZ =
      jumpPoseInput?.landRoll && jp.bodyRotZ < -Math.PI ? gp.bodyRotZ - Math.PI * 2 : gp.bodyRotZ;
    rig.bodyPivot.position.x = (jp.bodyPosX ?? 0) * w;
    rig.bodyPivot.position.y = gp.bodyPosY * k + jp.bodyPosY * w;
    rig.bodyPivot.rotation.set(
      gp.bodyRotX * k + jp.bodyRotX * w,
      gp.bodyRotY * k + jp.bodyRotY * w,
      gpRotZ * k + jp.bodyRotZ * w
    );
    rig.headPivot.rotation.set(
      gp.headRotX * k + jp.headRotX * w,
      gp.headRotY * k + jp.headRotY * w,
      gp.headRotZ * k + jp.headRotZ * w
    );
    rig.legL.rotation.set(gp.legLRotX * k + jp.legLRotX * w, 0, gp.legLRotZ * k + jp.legLRotZ * w);
    rig.legR.rotation.set(gp.legRRotX * k + jp.legRRotX * w, 0, gp.legRRotZ * k + jp.legRRotZ * w);
    rig.kneeL.rotation.set(gp.kneeLRotX * k + jp.kneeLRotX * w, 0, gp.kneeLRotZ * k + jp.kneeLRotZ * w);
    rig.kneeR.rotation.set(gp.kneeRRotX * k + jp.kneeRRotX * w, 0, gp.kneeRRotZ * k + jp.kneeRRotZ * w);
    rig.armL.rotation.set(gp.armLRotX * k + jp.armLRotX * w, 0, gp.armLRotZ * k + jp.armLRotZ * w);
    rig.elbowL.rotation.set(0, gp.elbowLRotY * k + jp.elbowLRotY * w, gp.elbowLRotZ * k + jp.elbowLRotZ * w);
    if (punchRatio > 0.05) {
      rig.bodyPivot.rotation.y = 0.34 * punchRatio;
      rig.armR.rotation.set(0, -0.15 * punchRatio, Math.PI * 0.54);
      rig.elbowR.rotation.set(0, 0, 0.15);
    } else {
      rig.armR.rotation.set(gp.armRRotX * k + jp.armRRotX * w, 0, gp.armRRotZ * k + jp.armRRotZ * w);
      rig.elbowR.rotation.set(0, gp.elbowRRotY * k + jp.elbowRRotY * w, gp.elbowRRotZ * k + jp.elbowRRotZ * w);
    }
    return;
  }

  const pose = computeCharacterLocomotionPoseInPlace(
    walkPhase,
    movingRatio,
    runBlend,
    locomotionHint,
    _runPoseScratch
  );
  applyLocomotionDynamicsToPose(pose, dynamics);
  const strafingActive =
    aimStrafeFwd !== undefined &&
    aimStrafeRight !== undefined &&
    Math.hypot(aimStrafeFwd, aimStrafeRight) > 0.05 &&
    (aimStrafeFwd < 0.96 || Math.abs(aimStrafeRight) > 0.04);
  if (strafingActive) {
    applyDirectionalAimLegsToPose(pose, {
      movingRatio,
      walkPhase,
      moveLocalFwd: aimStrafeFwd,
      moveLocalRight: aimStrafeRight,
    });
  }

  rig.bodyPivot.position.y = pose.bodyPosY;
  rig.bodyPivot.rotation.set(pose.bodyRotX, pose.bodyRotY, pose.bodyRotZ);
  rig.headPivot.rotation.set(pose.headRotX, pose.headRotY, pose.headRotZ);

  const legCounterYaw = strafingActive ? Math.max(-0.55, Math.min(0.55, -pose.bodyRotY)) : 0;
  rig.legL.rotation.set(pose.legLRotX, legCounterYaw, pose.legLRotZ);
  rig.legR.rotation.set(pose.legRRotX, legCounterYaw, pose.legRRotZ);
  rig.kneeL.rotation.set(pose.kneeLRotX, 0, pose.kneeLRotZ);
  rig.kneeR.rotation.set(pose.kneeRRotX, 0, pose.kneeRRotZ);

  rig.armL.rotation.set(pose.armLRotX, 0, pose.armLRotZ);
  rig.elbowL.rotation.set(0, pose.elbowLRotY, pose.elbowLRotZ);

  if (punchRatio > 0.05) {
    rig.bodyPivot.rotation.y = 0.34 * punchRatio;
    rig.armR.rotation.set(0, -0.15 * punchRatio, Math.PI * 0.54);
    rig.elbowR.rotation.set(0, 0, 0.15);
  } else {
    rig.armR.rotation.set(pose.armRRotX, 0, pose.armRRotZ);
    rig.elbowR.rotation.set(0, pose.elbowRRotY, pose.elbowRRotZ);
  }
}

export function applyCharacterAimPose(
  rig: CharacterRig,
  aimPitchRad: number,
  movingRatio: number,
  walkPhase: number,
  isAiming: boolean,
  recoil01: number,
  muzzleFlashActive: boolean,
  jumpY: number,
  aimYawRad = 0,
  torsoYawRad = 0,
  headYawRad = 0,
  headPitchRad = 0,
  runBlendOverride?: number,
  dynamics?: LocomotionDynamicsState,
  jumpPoseInput?: CharacterJumpPoseInput,
  locomotionHint?: CharacterLocomotionHint,
  moveLocalFwd = 1,
  moveLocalRight = 0,
  jumpDynamics?: JumpDynamicsState
): void {
  if (rig.pistolGroup) rig.pistolGroup.visible = true;
  if (rig.binocularsGroup) rig.binocularsGroup.visible = false;
  if (rig.muzzleFlashMesh) {
    rig.muzzleFlashMesh.visible = muzzleFlashActive;
    if (muzzleFlashActive) {
      rig.muzzleFlashMesh.rotation.y += 0.7;
    }
  }

  const runBlend =
    runBlendOverride !== undefined
      ? runBlendOverride
      : Math.max(0, Math.min(1, (movingRatio - 0.55) / 0.45));

  // When not actively aiming or firing, weapons never alter movement animations —
  // the pistol simply rides naturally in the swinging hand.
  if (!isAiming && recoil01 <= 0.02) {
    applyCharacterRunPose(
      rig,
      walkPhase,
      movingRatio,
      runBlend,
      jumpY,
      0,
      jumpPoseInput,
      dynamics,
      locomotionHint,
      moveLocalFwd,
      moveLocalRight,
      jumpDynamics
    );
    return;
  }

  const pose = computeCharacterLocomotionPoseInPlace(
    walkPhase,
    movingRatio,
    runBlend,
    locomotionHint,
    _runPoseScratch
  );
  applyLocomotionDynamicsToPose(pose, dynamics);
  applyDirectionalAimLegsToPose(pose, {
    movingRatio,
    walkPhase,
    moveLocalFwd,
    moveLocalRight,
  });
  const legCounterYaw = Math.max(-0.85, Math.min(0.85, -torsoYawRad));
  const inAir = jumpY > 0.05 || (jumpPoseInput !== undefined && jumpPoseInput.verticalVel > 0.6 && jumpY > 0.01);
  const windup01 = jumpPoseInput?.windup01 ?? 0;
  const inWindup = !inAir && windup01 > 0.001;
  const landRecover = jumpPoseInput ? jumpPoseInput.landRecover01 : 0;
  const aimJumpW = inAir
    ? Math.max(0, Math.min(1, jumpDynamics && jumpDynamics.initialized ? jumpDynamics.airBlend01 : 1))
    : inWindup
      ? Math.max(
          0,
          Math.min(
            1,
            jumpDynamics && jumpDynamics.initialized
              ? jumpDynamics.windupBlend01
              : jumpPoseInput?.mode === 'standing'
                ? 1
                : windup01 / 0.26
          )
        )
      : Math.max(0, Math.min(1, jumpDynamics && jumpDynamics.initialized ? jumpDynamics.landBlend01 : landRecover));

  if (inAir || inWindup || landRecover > 0.01 || aimJumpW > 0.008) {
    const jp = computeCharacterJumpPoseInPlace(
      jumpPoseInput ?? {
        verticalVel: 0,
        verticalY: jumpY,
        speed: movingRatio * 6.5,
        leadSide: -1,
        landRecover01: 0,
        landImpact: 0,
      },
      _jumpPoseScratch
    );
    applyJumpDynamicsToPose(jp, jumpDynamics);
    const w = aimJumpW;
    const k = 1 - w;
    rig.legL.rotation.set(pose.legLRotX * k + jp.legLRotX * w, legCounterYaw * k, pose.legLRotZ * k + jp.legLRotZ * w);
    rig.legR.rotation.set(pose.legRRotX * k + jp.legRRotX * w, legCounterYaw * k, pose.legRRotZ * k + jp.legRRotZ * w);
    rig.kneeL.rotation.set(pose.kneeLRotX * k + jp.kneeLRotX * w, 0, pose.kneeLRotZ * k + jp.kneeLRotZ * w);
    rig.kneeR.rotation.set(pose.kneeRRotX * k + jp.kneeRRotX * w, 0, pose.kneeRRotZ * k + jp.kneeRRotZ * w);
    rig.bodyPivot.position.y = pose.bodyPosY * 0.45 * k + jp.bodyPosY * w;
  } else {
    rig.legL.rotation.set(pose.legLRotX, legCounterYaw, pose.legLRotZ);
    rig.legR.rotation.set(pose.legRRotX, legCounterYaw, pose.legRRotZ);
    rig.kneeL.rotation.set(pose.kneeLRotX, 0, pose.kneeLRotZ);
    rig.kneeR.rotation.set(pose.kneeRRotX, 0, pose.kneeRRotZ);
    rig.bodyPivot.position.y = pose.bodyPosY * 0.45;
  }

  const pitchClamped = Math.max(-0.85, Math.min(0.85, aimPitchRad));
  const kick = recoil01 * 0.28;
  rig.bodyPivot.rotation.set(0, torsoYawRad, 0);
  rig.headPivot.rotation.set(0, headYawRad, headPitchRad);
  rig.armR.rotation.set(0, aimYawRad, Math.PI * 0.5 - pitchClamped + kick);
  rig.armL.rotation.set(0, aimYawRad - 0.56, Math.PI * 0.48 - pitchClamped * 0.92 + kick * 0.45);
  rig.elbowL.rotation.set(0, 0, 0);
  rig.elbowR.rotation.set(0, 0, 0);
}

export function applyCharacterMolotovPose(
  rig: CharacterRig,
  aimPitchRad: number,
  movingRatio: number,
  walkPhase: number,
  isAiming: boolean,
  throwAnim01: number,
  jumpY: number,
  timeSec: number,
  hasBottle: boolean,
  heldKind: 'molotov' | 'grenade' = 'molotov',
  runBlendOverride?: number,
  dynamics?: LocomotionDynamicsState,
  jumpPoseInput?: CharacterJumpPoseInput,
  locomotionHint?: CharacterLocomotionHint,
  moveLocalFwd = 1,
  moveLocalRight = 0,
  jumpDynamics?: JumpDynamicsState
): void {
  if (rig.pistolGroup) rig.pistolGroup.visible = false;
  if (rig.binocularsGroup) rig.binocularsGroup.visible = false;
  if (rig.muzzleFlashMesh) rig.muzzleFlashMesh.visible = false;
  const showHeld = hasBottle && throwAnim01 < 0.2;
  if (rig.molotovGroup) {
    rig.molotovGroup.visible = showHeld && heldKind === 'molotov';
    if (rig.molotovFlameMesh && rig.molotovGroup.visible) {
      const flk = 0.84 + 0.32 * Math.sin(timeSec * 22.0) + 0.15 * Math.cos(timeSec * 31.0);
      rig.molotovFlameMesh.scale.set(flk, 0.86 + 0.34 * Math.sin(timeSec * 27.0), flk);
      rig.molotovFlameMesh.rotation.y = timeSec * 5.2;
    }
  }
  if (rig.grenadeGroup) {
    rig.grenadeGroup.visible = showHeld && heldKind === 'grenade';
  }

  const runBlend =
    runBlendOverride !== undefined
      ? runBlendOverride
      : Math.max(0, Math.min(1, (movingRatio - 0.55) / 0.45));

  // When not actively aiming or throwing, throwables never alter movement animations —
  // the bottle/grenade simply rides naturally in the swinging hand.
  if (!isAiming && throwAnim01 <= 0.02) {
    if (rig.molotovGroup) rig.molotovGroup.rotation.set(0, 0, -0.78);
    if (rig.grenadeGroup) rig.grenadeGroup.rotation.set(0, 0, -0.78);
    applyCharacterRunPose(
      rig,
      walkPhase,
      movingRatio,
      runBlend,
      jumpY,
      0,
      jumpPoseInput,
      dynamics,
      locomotionHint,
      moveLocalFwd,
      moveLocalRight,
      jumpDynamics
    );
    return;
  }

  const pose = computeCharacterLocomotionPoseInPlace(
    walkPhase,
    movingRatio,
    runBlend,
    locomotionHint,
    _runPoseScratch
  );
  applyLocomotionDynamicsToPose(pose, dynamics);
  applyDirectionalAimLegsToPose(pose, {
    movingRatio,
    walkPhase,
    moveLocalFwd,
    moveLocalRight,
  });
  const legCounterYaw = 0.22;
  const inAir = jumpY > 0.05 || (jumpPoseInput !== undefined && jumpPoseInput.verticalVel > 0.6 && jumpY > 0.01);
  const windup01 = jumpPoseInput?.windup01 ?? 0;
  const inWindup = !inAir && windup01 > 0.001;
  const landRecover = jumpPoseInput ? jumpPoseInput.landRecover01 : 0;
  const throwJumpW = inAir
    ? Math.max(0, Math.min(1, jumpDynamics && jumpDynamics.initialized ? jumpDynamics.airBlend01 : 1))
    : inWindup
      ? Math.max(
          0,
          Math.min(
            1,
            jumpDynamics && jumpDynamics.initialized
              ? jumpDynamics.windupBlend01
              : jumpPoseInput?.mode === 'standing'
                ? 1
                : windup01 / 0.26
          )
        )
      : Math.max(0, Math.min(1, jumpDynamics && jumpDynamics.initialized ? jumpDynamics.landBlend01 : landRecover));

  if (inAir || inWindup || landRecover > 0.01 || throwJumpW > 0.008) {
    const jp = computeCharacterJumpPoseInPlace(
      jumpPoseInput ?? {
        verticalVel: 0,
        verticalY: jumpY,
        speed: movingRatio * 6.5,
        leadSide: -1,
        landRecover01: 0,
        landImpact: 0,
      },
      _jumpPoseScratch
    );
    applyJumpDynamicsToPose(jp, jumpDynamics);
    const w = throwJumpW;
    const k = 1 - w;
    rig.legL.rotation.set(pose.legLRotX * k + jp.legLRotX * w, legCounterYaw * k, pose.legLRotZ * k + jp.legLRotZ * w);
    rig.legR.rotation.set(pose.legRRotX * k + jp.legRRotX * w, legCounterYaw * k, pose.legRRotZ * k + jp.legRRotZ * w);
    rig.kneeL.rotation.set(pose.kneeLRotX * k + jp.kneeLRotX * w, 0, pose.kneeLRotZ * k + jp.kneeLRotZ * w);
    rig.kneeR.rotation.set(pose.kneeRRotX * k + jp.kneeRRotX * w, 0, pose.kneeRRotZ * k + jp.kneeRRotZ * w);
    rig.bodyPivot.position.y = pose.bodyPosY * (isAiming ? 0.55 : 1.0) * k + jp.bodyPosY * w;
  } else {
    rig.legL.rotation.set(pose.legLRotX, legCounterYaw, pose.legLRotZ);
    rig.legR.rotation.set(pose.legRRotX, legCounterYaw, pose.legRRotZ);
    rig.kneeL.rotation.set(pose.kneeLRotX, 0, pose.kneeLRotZ);
    rig.kneeR.rotation.set(pose.kneeRRotX, 0, pose.kneeRRotZ);
    rig.bodyPivot.position.y = pose.bodyPosY * (isAiming ? 0.55 : 1.0);
  }

  if (throwAnim01 > 0.02) {
    // Crisp overhand throw whip motion
    const swing = Math.sin((1 - throwAnim01) * Math.PI);
    rig.bodyPivot.rotation.set(0, -0.26 + swing * 0.58, -0.08 * swing);
    rig.armR.rotation.set(0, 0.12, 2.35 - (1 - throwAnim01) * 1.65);
    rig.elbowR.rotation.set(0, 0, 0.25);
    rig.armL.rotation.set(0.12, 0, -0.42);
    if (rig.molotovGroup) rig.molotovGroup.rotation.set(0, 0, -0.8);
    if (rig.grenadeGroup) rig.grenadeGroup.rotation.set(0, 0, -0.8);
  } else {
    const pitchClamped = Math.max(-0.7, Math.min(0.7, aimPitchRad));
    rig.bodyPivot.rotation.set(0, -0.22, 0);
    rig.headPivot.rotation.set(0, 0.22, -pitchClamped * 0.45);
    // Raise throwable cocked above right shoulder ready to throw along parabolic arc
    rig.armR.rotation.set(-0.22, -0.18, 2.08 - pitchClamped * 0.42);
    rig.elbowR.rotation.set(0, 0, 0.58);
    rig.armL.rotation.set(0.24, 0.32, 0.92);
    if (rig.molotovGroup) rig.molotovGroup.rotation.set(0, 0, -2.55 + pitchClamped * 0.35);
    if (rig.grenadeGroup) rig.grenadeGroup.rotation.set(0, 0, -2.55 + pitchClamped * 0.35);
  }
}

function smooth01(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

function lerpNum(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Applies the binocular look-through-lenses pose or the stow-into-right-back-pocket animation.
 * The binocular prop stays attached to the right forearm and disappears once tucked into the back pocket.
 */
export function applyCharacterBinocularsPose(
  rig: CharacterRig,
  opts: {
    mode: 'look' | 'stow';
    stowProgress01?: number;
    aimPitchRad?: number;
    timeSec?: number;
  }
): void {
  if (rig.pistolGroup) rig.pistolGroup.visible = false;
  if (rig.muzzleFlashMesh) rig.muzzleFlashMesh.visible = false;
  if (rig.molotovGroup) rig.molotovGroup.visible = false;
  if (rig.grenadeGroup) rig.grenadeGroup.visible = false;

  const pitchClamped = Math.max(-0.55, Math.min(0.55, opts.aimPitchRad ?? 0));
  const breath = Math.sin((opts.timeSec ?? 0) * 2.1) * 0.008;

  // Eye-level two-handed hold (calibrated against CharacterRig anatomical pivots)
  const lookArmR: [number, number, number] = [-0.40, 0.0, 1.70 - pitchClamped * 0.45];
  const lookElR: [number, number, number] = [0.90, 0.0, 1.40];
  const lookArmL: [number, number, number] = [0.40, 0.0, 1.70 - pitchClamped * 0.45];
  const lookElL: [number, number, number] = [-0.90, 0.0, 1.40];
  const lookBinoPos: [number, number, number] = [-0.073, -0.36, -0.085];
  const lookBinoRot: [number, number, number] = [-0.762, 0.742, -2.595];

  if (opts.mode === 'look') {
    if (rig.binocularsGroup) {
      rig.binocularsGroup.visible = true;
      rig.binocularsGroup.position.set(lookBinoPos[0], lookBinoPos[1], lookBinoPos[2]);
      rig.binocularsGroup.rotation.set(lookBinoRot[0], lookBinoRot[1], lookBinoRot[2]);
    }
    rig.bodyPivot.position.y = breath;
    rig.bodyPivot.rotation.set(0, 0, -pitchClamped * 0.08);
    rig.headPivot.rotation.set(0, 0, -pitchClamped * 0.55);
    rig.armR.rotation.set(lookArmR[0], lookArmR[1], lookArmR[2]);
    rig.elbowR.rotation.set(lookElR[0], lookElR[1], lookElR[2]);
    rig.armL.rotation.set(lookArmL[0], lookArmL[1], lookArmL[2]);
    rig.elbowL.rotation.set(lookElL[0], lookElL[1], lookElL[2]);
    return;
  }

  // Stow mode (third-person readable): lower from eyes -> chest -> swing clear around right hip
  // -> right back pocket -> tuck & disappear -> swing back out to neutral idle
  const p = Math.max(0, Math.min(1, opts.stowProgress01 ?? 0));

  const chestArmR: [number, number, number] = [-0.34, 0.70, 0.68];
  const chestElR: [number, number, number] = [0.50, 0.0, 1.60];
  const chestArmL: [number, number, number] = [0.34, -0.70, 0.68];
  const chestElL: [number, number, number] = [-0.50, 0.0, 1.60];

  // Clear-the-waist waypoint so the right forearm never clips the ribs while swinging behind
  const sideClearArmR: [number, number, number] = [-0.26, 0.0, -0.06];
  const sideClearElR: [number, number, number] = [0.22, 0.0, -0.08];

  // Reach behind right hip to the right back pocket opening
  const backPocketArmR: [number, number, number] = [-0.20, 0.0, -0.44];
  const backPocketElR: [number, number, number] = [0.74, 0.0, -0.12];
  // Push binoculars down/in into the right back pocket
  const backPocketTuckArmR: [number, number, number] = [-0.08, 0.0, -0.34];
  const backPocketTuckElR: [number, number, number] = [0.68, 0.0, -0.08];

  const idleArmR: [number, number, number] = [0.04, 0.0, 0.04];
  const idleElR: [number, number, number] = [0.0, 0.0, 0.12];
  const idleArmL: [number, number, number] = [-0.04, 0.0, 0.04];
  const idleElL: [number, number, number] = [0.0, 0.0, 0.12];

  const holdBinoPos: [number, number, number] = [0.01, -0.25, -0.02];
  const holdBinoRot: [number, number, number] = [0.0, 0.25, -0.95];
  const backOpenBinoPos: [number, number, number] = [-0.03, -0.25, -0.03];
  const backOpenBinoRot: [number, number, number] = [0.15, -0.45, -1.15];

  let bRollX = 0;
  let bYawY = 0;
  let bPitchZ = 0;
  let bDropY = 0;
  let hYawY = 0;
  let hPitchZ = 0;
  let aRX = 0;
  let aRY = 0;
  let aRZ = 0;
  let eRX = 0;
  let eRY = 0;
  let eRZ = 0;
  let aLX = 0;
  let aLY = 0;
  let aLZ = 0;
  let eLX = 0;
  let eLY = 0;
  let eLZ = 0;
  let bpx = lookBinoPos[0];
  let bpy = lookBinoPos[1];
  let bpz = lookBinoPos[2];
  let brx = lookBinoRot[0];
  let bry = lookBinoRot[1];
  let brz = lookBinoRot[2];

  if (p < 0.22) {
    // Lower from eyes down to chest with both hands
    const t = smooth01(p / 0.22);
    aRX = lerpNum(lookArmR[0], chestArmR[0], t);
    aRY = lerpNum(lookArmR[1], chestArmR[1], t);
    aRZ = lerpNum(lookArmR[2], chestArmR[2], t);
    eRX = lerpNum(lookElR[0], chestElR[0], t);
    eRY = lerpNum(lookElR[1], chestElR[1], t);
    eRZ = lerpNum(lookElR[2], chestElR[2], t);
    aLX = lerpNum(lookArmL[0], chestArmL[0], t);
    aLY = lerpNum(lookArmL[1], chestArmL[1], t);
    aLZ = lerpNum(lookArmL[2], chestArmL[2], t);
    eLX = lerpNum(lookElL[0], chestElL[0], t);
    eLY = lerpNum(lookElL[1], chestElL[1], t);
    eLZ = lerpNum(lookElL[2], chestElL[2], t);
    hPitchZ = lerpNum(-pitchClamped * 0.45, -0.20, t);
    bpx = lerpNum(lookBinoPos[0], holdBinoPos[0], t);
    bpy = lerpNum(lookBinoPos[1], holdBinoPos[1], t);
    bpz = lerpNum(lookBinoPos[2], holdBinoPos[2], t);
    brx = lerpNum(lookBinoRot[0], holdBinoRot[0], t);
    bry = lerpNum(lookBinoRot[1], holdBinoRot[1], t);
    brz = lerpNum(lookBinoRot[2], holdBinoRot[2], t);
  } else if (p < 0.42) {
    // Left arm relaxes down; right arm swings clear around the right side of the waist
    const t = smooth01((p - 0.22) / 0.20);
    aRX = lerpNum(chestArmR[0], sideClearArmR[0], t);
    aRY = lerpNum(chestArmR[1], sideClearArmR[1], t);
    aRZ = lerpNum(chestArmR[2], sideClearArmR[2], t);
    eRX = lerpNum(chestElR[0], sideClearElR[0], t);
    eRY = lerpNum(chestElR[1], sideClearElR[1], t);
    eRZ = lerpNum(chestElR[2], sideClearElR[2], t);
    aLX = lerpNum(chestArmL[0], idleArmL[0], t);
    aLY = lerpNum(chestArmL[1], idleArmL[1], t);
    aLZ = lerpNum(chestArmL[2], idleArmL[2], t);
    eLX = lerpNum(chestElL[0], idleElL[0], t);
    eLY = lerpNum(chestElL[1], idleElL[1], t);
    eLZ = lerpNum(chestElL[2], idleElL[2], t);
    bRollX = lerpNum(0, 0.025, t);
    bYawY = lerpNum(0, -0.08, t);
    bPitchZ = lerpNum(0, -0.02, t);
    bDropY = lerpNum(0, -0.01, t);
    hYawY = lerpNum(0, -0.14, t);
    hPitchZ = lerpNum(-0.20, -0.24, t);
    bpx = lerpNum(holdBinoPos[0], backOpenBinoPos[0], t);
    bpy = lerpNum(holdBinoPos[1], backOpenBinoPos[1], t);
    bpz = lerpNum(holdBinoPos[2], backOpenBinoPos[2], t);
    brx = lerpNum(holdBinoRot[0], backOpenBinoRot[0], t);
    bry = lerpNum(holdBinoRot[1], backOpenBinoRot[1], t);
    brz = lerpNum(holdBinoRot[2], backOpenBinoRot[2], t);
  } else if (p < 0.62) {
    // Reach behind the right hip to the opening of the right back pocket
    const t = smooth01((p - 0.42) / 0.20);
    aRX = lerpNum(sideClearArmR[0], backPocketArmR[0], t);
    aRY = lerpNum(sideClearArmR[1], backPocketArmR[1], t);
    aRZ = lerpNum(sideClearArmR[2], backPocketArmR[2], t);
    eRX = lerpNum(sideClearElR[0], backPocketElR[0], t);
    eRY = lerpNum(sideClearElR[1], backPocketElR[1], t);
    eRZ = lerpNum(sideClearElR[2], backPocketElR[2], t);
    aLX = idleArmL[0];
    aLY = idleArmL[1];
    aLZ = idleArmL[2];
    eLX = idleElL[0];
    eLY = idleElL[1];
    eLZ = idleElL[2];
    bRollX = lerpNum(0.025, 0.05, t);
    bYawY = lerpNum(-0.08, -0.18, t);
    bPitchZ = lerpNum(-0.02, -0.05, t);
    bDropY = lerpNum(-0.01, -0.024, t);
    hYawY = lerpNum(-0.14, -0.32, t);
    hPitchZ = lerpNum(-0.24, -0.30, t);
    bpx = backOpenBinoPos[0];
    bpy = backOpenBinoPos[1];
    bpz = backOpenBinoPos[2];
    brx = backOpenBinoRot[0];
    bry = backOpenBinoRot[1];
    brz = backOpenBinoRot[2];
  } else if (p < 0.78) {
    // Tuck binoculars inside the right back pocket (prop disappears at BINOCULARS_HIDE_PROP_PROGRESS)
    const t = smooth01((p - 0.62) / 0.16);
    aRX = lerpNum(backPocketArmR[0], backPocketTuckArmR[0], t);
    aRY = lerpNum(backPocketArmR[1], backPocketTuckArmR[1], t);
    aRZ = lerpNum(backPocketArmR[2], backPocketTuckArmR[2], t);
    eRX = lerpNum(backPocketElR[0], backPocketTuckElR[0], t);
    eRY = lerpNum(backPocketElR[1], backPocketTuckElR[1], t);
    eRZ = lerpNum(backPocketElR[2], backPocketTuckElR[2], t);
    aLX = idleArmL[0];
    aLY = idleArmL[1];
    aLZ = idleArmL[2];
    eLX = idleElL[0];
    eLY = idleElL[1];
    eLZ = idleElL[2];
    bRollX = lerpNum(0.05, 0.06, t);
    bYawY = lerpNum(-0.18, -0.22, t);
    bPitchZ = lerpNum(-0.05, -0.06, t);
    bDropY = lerpNum(-0.024, -0.032, t);
    hYawY = lerpNum(-0.32, -0.36, t);
    hPitchZ = -0.30;
    bpx = lerpNum(backOpenBinoPos[0], 0.01, t);
    bpy = lerpNum(backOpenBinoPos[1], -0.20, t);
    bpz = lerpNum(backOpenBinoPos[2], -0.04, t);
    brx = backOpenBinoRot[0];
    bry = backOpenBinoRot[1];
    brz = backOpenBinoRot[2];
  } else {
    // Pull empty right hand smoothly around the side and return posture to neutral idle
    const t = smooth01((p - 0.78) / 0.22);
    if (t < 0.45) {
      const u = smooth01(t / 0.45);
      aRX = lerpNum(backPocketTuckArmR[0], sideClearArmR[0] * 0.65, u);
      aRY = lerpNum(backPocketTuckArmR[1], sideClearArmR[1] * 0.65, u);
      aRZ = lerpNum(backPocketTuckArmR[2], sideClearArmR[2] * 0.65, u);
      eRX = lerpNum(backPocketTuckElR[0], sideClearElR[0] * 0.65, u);
      eRY = lerpNum(backPocketTuckElR[1], sideClearElR[1] * 0.65, u);
      eRZ = lerpNum(backPocketTuckElR[2], sideClearElR[2] * 0.65, u);
    } else {
      const u = smooth01((t - 0.45) / 0.55);
      aRX = lerpNum(sideClearArmR[0] * 0.65, idleArmR[0], u);
      aRY = lerpNum(sideClearArmR[1] * 0.65, idleArmR[1], u);
      aRZ = lerpNum(sideClearArmR[2] * 0.65, idleArmR[2], u);
      eRX = lerpNum(sideClearElR[0] * 0.65, idleElR[0], u);
      eRY = lerpNum(sideClearElR[1] * 0.65, idleElR[1], u);
      eRZ = lerpNum(sideClearElR[2] * 0.65, idleElR[2], u);
    }
    aLX = idleArmL[0];
    aLY = idleArmL[1];
    aLZ = idleArmL[2];
    eLX = idleElL[0];
    eLY = idleElL[1];
    eLZ = idleElL[2];
    bRollX = lerpNum(0.06, 0, t);
    bYawY = lerpNum(-0.22, 0, t);
    bPitchZ = lerpNum(-0.06, 0, t);
    bDropY = lerpNum(-0.032, 0, t);
    hYawY = lerpNum(-0.36, 0, t);
    hPitchZ = lerpNum(-0.30, 0, t);
  }

  if (rig.binocularsGroup) {
    const showProp = p < BINOCULARS_HIDE_PROP_PROGRESS;
    rig.binocularsGroup.visible = showProp;
    if (showProp) {
      rig.binocularsGroup.position.set(bpx, bpy, bpz);
      rig.binocularsGroup.rotation.set(brx, bry, brz);
    }
  }

  rig.bodyPivot.position.y = breath * (1 - p) + bDropY;
  rig.bodyPivot.rotation.set(bRollX, bYawY, bPitchZ);
  rig.headPivot.rotation.set(0, hYawY, hPitchZ);
  rig.armR.rotation.set(aRX, aRY, aRZ);
  rig.elbowR.rotation.set(eRX, eRY, eRZ);
  rig.armL.rotation.set(aLX, aLY, aLZ);
  rig.elbowL.rotation.set(eLX, eLY, eLZ);
}

/**
 * Applies expressive hijack / door-forcing / seat-entry poses for the protagonist.
 */
export function applyCharacterHijackPose(
  rig: CharacterRig,
  pose:
    | 'walk'
    | 'force_door'
    | 'open_door'
    | 'pull_driver'
    | 'enter_seat'
    | 'moto_pickup_pull'
    | 'moto_pickup_push'
    | 'moto_mount',
  phase01: number,
  boardingSide: -1 | 1 = -1
): void {
  const t = Math.max(0, Math.min(1, phase01));
  if (pose === 'walk') {
    const s = Math.sin(t * Math.PI * 3);
    rig.bodyPivot.position.set(0, Math.abs(s) * 0.05, 0);
    rig.bodyPivot.rotation.set(0, 0, 0);
    rig.legL.rotation.set(0, 0, s * 0.55);
    rig.legR.rotation.set(0, 0, -s * 0.55);
    rig.armL.rotation.set(0, 0, -s * 0.45);
    rig.armR.rotation.set(0, 0, 0.55);
    return;
  }

  if (pose === 'force_door') {
    // 3 heavy yanks prying at a locked car door handle
    const yank = Math.max(0, Math.sin(t * Math.PI * 3));
    rig.bodyPivot.position.set(0, -0.08 * yank, 0);
    rig.bodyPivot.rotation.set(0, 0, -0.14 + yank * 0.34);
    rig.legL.position.z = -0.15;
    rig.legR.position.z = 0.15;
    rig.legL.rotation.set(0, 0, -0.22 - yank * 0.14);
    rig.legR.rotation.set(0, 0, 0.24 + yank * 0.12);
    rig.armL.rotation.set(0.14, 0, 1.32 - yank * 0.52);
    rig.armR.rotation.set(-0.14, 0, 1.24 - yank * 0.48);
    return;
  }

  if (pose === 'open_door') {
    rig.bodyPivot.position.set(0, 0, 0);
    rig.bodyPivot.rotation.set(0, -0.22 * t, 0.1 * t);
    rig.legL.rotation.set(0, 0, -0.1);
    rig.legR.rotation.set(0, 0, 0.12);
    rig.armL.rotation.set(0, 0, 0.2);
    rig.armR.rotation.set(-0.1, 0, 1.25 - t * 0.65);
    return;
  }

  if (pose === 'pull_driver') {
    // Reach into cabin, grab driver shoulder/jacket, and drag them out backward
    const pull = Math.sin(t * Math.PI);
    rig.bodyPivot.position.set(0, -0.05 * pull, 0);
    rig.bodyPivot.rotation.set(0, -0.32 * t, -0.15 + pull * 0.42);
    rig.legL.rotation.set(0, 0, -0.28 * pull);
    rig.legR.rotation.set(0, 0, 0.32 * pull);
    rig.armL.rotation.set(0.16, 0, 1.4 - t * 0.92);
    rig.armR.rotation.set(-0.16, 0, 1.35 - t * 0.88);
    return;
  }

  if (pose === 'enter_seat') {
    const crouch = Math.sin(t * Math.PI) * 0.24 + t * 0.38;
    rig.bodyPivot.position.set(0, -crouch, 0);
    rig.bodyPivot.rotation.set(0, 0, -0.12 * Math.sin(t * Math.PI));
    rig.legL.rotation.set(0, 0, 0.45 + 0.75 * t);
    rig.legR.rotation.set(0, 0, 0.15 + 0.95 * t);
    rig.armL.rotation.set(0.1, 0, 0.65 + 0.4 * t);
    rig.armR.rotation.set(-0.1, 0, 0.75 + 0.35 * t);
    return;
  }

  if (pose === 'moto_pickup_pull') {
    // Standing on sky-facing high side: crouch & grab upper bars/frame, then heave backward pulling bike upright
    const grab = Math.min(1, t / 0.28);
    const heaveRaw = Math.max(0, (t - 0.28) / 0.72);
    const heave = heaveRaw * heaveRaw * (3 - 2 * heaveRaw);
    const crouch = grab * 0.24 * (1 - heave * 0.82);
    const torsoTilt = -0.56 * grab + 0.80 * heave; // leans deep forward, then pulls past vertical
    rig.bodyPivot.position.set(0, -crouch, 0);
    rig.bodyPivot.rotation.set(0, 0, torsoTilt);
    rig.legL.position.z = -0.16;
    rig.legR.position.z = 0.16;
    rig.legL.rotation.set(-0.10, 0, 0.32 * grab - 0.46 * heave);
    rig.legR.rotation.set(0.10, 0, 0.22 * grab - 0.34 * heave);
    rig.armL.rotation.set(0.12, 0, 1.38 * grab - 0.76 * heave);
    rig.armR.rotation.set(-0.12, 0, 1.34 * grab - 0.72 * heave);
    return;
  }

  if (pose === 'moto_pickup_push') {
    // Standing on grounded low side: drop into deep crouch beside underside, then drive hips & arms forward/up pushing bike away
    const crouchIn = Math.min(1, t / 0.26);
    const pushRaw = Math.max(0, (t - 0.26) / 0.74);
    const push = pushRaw * pushRaw * (3 - 2 * pushRaw);
    const crouch = crouchIn * 0.34 * (1 - push * 0.90);
    const torsoTilt = -0.44 * crouchIn - 0.14 * Math.sin(push * Math.PI) + 0.26 * push;
    rig.bodyPivot.position.set(0, -crouch, 0);
    rig.bodyPivot.rotation.set(0, 0, torsoTilt);
    rig.legL.position.z = -0.18;
    rig.legR.position.z = 0.18;
    rig.legL.rotation.set(-0.12, 0, 0.50 * crouchIn - 0.58 * push);
    rig.legR.rotation.set(0.12, 0, 0.36 * crouchIn - 0.48 * push);
    rig.armL.rotation.set(0.14, 0, 0.88 * crouchIn + 0.96 * push);
    rig.armR.rotation.set(-0.14, 0, 0.88 * crouchIn + 0.96 * push);
    return;
  }

  // 'moto_mount': identical leg-swing-over mirrored seamlessly for left (-1) and right (+1) boarding
  const arc = Math.sin(t * Math.PI);
  rig.bodyPivot.position.set(0, -0.52 * t, 0);
  rig.bodyPivot.rotation.set(0, 0, -0.22 * t);
  rig.legL.position.z = -0.12 - 0.1 * t;
  rig.legR.position.z = 0.12 + 0.1 * t;
  if (boardingSide === -1) {
    rig.legL.rotation.set(-0.2 * t, 0, 0.58 * t);
    rig.legR.rotation.set(0.22 * t + arc * 0.95, 0, 0.58 * t);
  } else {
    rig.legR.rotation.set(0.2 * t, 0, 0.58 * t);
    rig.legL.rotation.set(-(0.22 * t + arc * 0.95), 0, 0.58 * t);
  }
  rig.armL.rotation.set(0.12 * t, 0, 1.12 * t);
  rig.armR.rotation.set(-0.12 * t, 0, 1.12 * t);
}

const _pickupIkMat = new THREE.Matrix4();
const _pickupIkQuat = new THREE.Quaternion();

/**
 * Applies full procedural 2-bone arm + grounded-leg IK for lifting a fallen motorcycle.
 * Locks both palms onto the live rotated tank & seat grip points while keeping feet flat on asphalt
 * and hips/torso strictly outside the motorcycle hull.
 */
export function applyCharacterMotoPickupPose(
  rig: CharacterRig,
  vehicleKind: VehicleKind,
  fallAngle: number,
  boardingSide: MotoPickupSide,
  mode: MotoPickupKind,
  phase01: number
): void {
  const sol = solveMotoPickupPose(vehicleKind, fallAngle, boardingSide, mode, phase01);

  rig.bodyPivot.position.set(sol.bodyPivotPos.x, sol.bodyPivotPos.y, sol.bodyPivotPos.z);
  rig.bodyPivot.rotation.set(0, 0, sol.bodyPivotRotZ);
  rig.headPivot.rotation.set(0, 0, sol.headRotZ);

  rig.legL.position.set(0, 0.62, sol.legL.hipPosZ);
  rig.legR.position.set(0, 0.62, sol.legR.hipPosZ);
  rig.legL.rotation.set(0, 0, sol.legL.thighRotZ);
  rig.legR.rotation.set(0, 0, sol.legR.thighRotZ);
  rig.kneeL.rotation.set(0, 0, sol.legL.kneeRotZ);
  rig.kneeR.rotation.set(0, 0, sol.legR.kneeRotZ);

  const mL = sol.armL.mat;
  _pickupIkMat.set(
    mL[0], mL[1], mL[2], 0,
    mL[3], mL[4], mL[5], 0,
    mL[6], mL[7], mL[8], 0,
    0, 0, 0, 1
  );
  _pickupIkQuat.setFromRotationMatrix(_pickupIkMat);
  rig.armL.rotation.setFromQuaternion(_pickupIkQuat, 'YXZ');
  rig.elbowL.rotation.set(0, 0, sol.armL.elbowZ);

  const mR = sol.armR.mat;
  _pickupIkMat.set(
    mR[0], mR[1], mR[2], 0,
    mR[3], mR[4], mR[5], 0,
    mR[6], mR[7], mR[8], 0,
    0, 0, 0, 1
  );
  _pickupIkQuat.setFromRotationMatrix(_pickupIkMat);
  rig.armR.rotation.setFromQuaternion(_pickupIkQuat, 'YXZ');
  rig.elbowR.rotation.set(0, 0, sol.armR.elbowZ);
}

/**
 * Applies smooth, continuous dismount & door-closing poses matching seat height and doorway clearances.
 */
export function applyCharacterExitPose(
  rig: CharacterRig,
  pose: 'car_open_door' | 'car_exit_seat' | 'car_close_door' | 'moto_dismount',
  phase01: number,
  vehicleKind: VehicleKind,
  seatHeightOffsetM = 0
): void {
  const t = Math.max(0, Math.min(1, phase01));
  const ease = t * t * (3 - 2 * t);

  if (rig.pistolGroup) rig.pistolGroup.visible = false;
  if (rig.muzzleFlashMesh) rig.muzzleFlashMesh.visible = false;

  if (pose === 'car_open_door') {
    // Seated inside driverSeatAnchor: unlatch & push door outward on left (-Z)
    rig.root.position.set(0, 0, 0);
    rig.root.rotation.set(0, 0, 0);
    rig.bodyPivot.position.set(0, -0.62, 0);
    rig.bodyPivot.rotation.set(-0.08 * ease, 0.24 * ease, 0.06 - 0.1 * ease);
    rig.headPivot.rotation.set(0, 0.32 * ease, 0);
    rig.legL.position.z = -0.12;
    rig.legR.position.z = 0.12;
    rig.legL.rotation.set(-0.12 * ease, 0, 1.25 - 0.22 * ease);
    rig.legR.rotation.set(0, 0, 1.25);
    rig.kneeL.rotation.set(0, 0, -0.15 * ease);
    rig.kneeR.rotation.set(0, 0, 0);
    rig.armL.rotation.set(0.32 + 0.55 * ease, 0, 1.12 - 0.22 * ease);
    rig.elbowL.rotation.set(0, 0, 0.28 * (1 - ease));
    rig.armR.rotation.set(-0.1, 0, 1.05 * (1 - 0.35 * ease));
    return;
  }

  if (pose === 'car_exit_seat') {
    // Rising from cabin height onto pavement while swinging legs out left and clearing roof rail
    const duckArc = Math.sin(t * Math.PI);
    const bodyY = seatHeightOffsetM - duckArc * (vehicleKind === 'bus' ? 0.1 : 0.16);
    rig.bodyPivot.position.set(0, bodyY, 0);
    rig.bodyPivot.rotation.set(0.06 * (1 - ease), 0.14 * (1 - ease), -0.18 * duckArc);
    rig.headPivot.rotation.set(0, 0.12 * (1 - ease), 0.12 * duckArc);

    const sitRem = 1 - ease;
    rig.legL.position.z = -0.13;
    rig.legR.position.z = 0.13;
    rig.legL.rotation.set(-0.12 * sitRem, 0, 0.92 * sitRem + duckArc * 0.28);
    rig.legR.rotation.set(0.10 * sitRem, 0, 1.18 * sitRem + Math.sin(t * Math.PI * 0.85) * 0.22);
    rig.kneeL.rotation.set(0, 0, -0.35 * sitRem);
    rig.kneeR.rotation.set(0, 0, -0.45 * sitRem);

    rig.armL.rotation.set(0.25 * sitRem, 0, 0.72 * sitRem + 0.12 * duckArc);
    rig.armR.rotation.set(-0.12 * sitRem, 0, 0.62 * sitRem);
    return;
  }

  if (pose === 'car_close_door') {
    // Standing beside car, pushing door shut gently then returning arms to natural standing rest
    const pushArc = Math.sin(t * Math.PI);
    const swayFade = 1 - ease;
    rig.bodyPivot.position.set(0, -0.04 * pushArc, 0);
    rig.bodyPivot.rotation.set(0, -0.22 * pushArc, -0.08 * pushArc);
    rig.headPivot.rotation.set(0, 0.12 * swayFade, 0);
    rig.legL.position.z = -0.12;
    rig.legR.position.z = 0.12;
    rig.legL.rotation.set(0, 0, -0.12 * pushArc);
    rig.legR.rotation.set(0, 0, 0.14 * pushArc);
    rig.armL.rotation.set(0.08 * swayFade, 0, 0.28 * pushArc);
    rig.armR.rotation.set(-0.14 * pushArc, 0, 1.05 * pushArc);
    return;
  }

  // 'moto_dismount': shift weight to left planted boot, swing right leg over rear saddle, stand upright
  const legArc = Math.sin(t * Math.PI);
  const sitRem = 1 - ease;
  rig.bodyPivot.position.set(0, seatHeightOffsetM - 0.04 * legArc, 0);
  rig.bodyPivot.rotation.set(-0.12 * legArc, 0.24 * legArc, -0.22 * sitRem);
  rig.headPivot.rotation.set(0, 0.16 * sitRem, 0);
  rig.legL.position.z = -0.22 + 0.1 * ease;
  rig.legR.position.z = 0.22 - 0.1 * ease;
  rig.legL.rotation.set(-0.24 * sitRem, 0, 0.28 * sitRem);
  rig.legR.rotation.set(0.28 * sitRem + legArc * 0.98, 0, 0.56 * sitRem);
  rig.kneeL.rotation.set(0, 0, -0.25 * sitRem);
  rig.kneeR.rotation.set(0, 0, -0.45 * sitRem);
  rig.armL.rotation.set(0.12 * sitRem, 0, 1.08 * sitRem);
  rig.armR.rotation.set(-0.12 * sitRem, 0, 1.08 * sitRem);
}

const _footArrestPoseScratch = createCharacterArrestPoseScratch();
const _arrestIkScratch = createTwoBoneArmIkScratch();
const _arrestTargetWorld = new THREE.Vector3();
const _arrestTargetLocal = new THREE.Vector3();
const _arrestInvBodyMat = new THREE.Matrix4();

function blendRigArmTowardWorldTarget(
  rig: CharacterRig,
  side: 'left' | 'right',
  worldTarget: THREE.Vector3,
  weight: number
): void {
  const w = Math.max(0, Math.min(1, weight));
  if (w <= 0.001) return;
  _arrestInvBodyMat.copy(rig.bodyPivot.matrixWorld).invert();
  _arrestTargetLocal.copy(worldTarget).applyMatrix4(_arrestInvBodyMat);
  const sZ = side === 'left' ? -RIG_SHOULDER_LOCAL_Z : RIG_SHOULDER_LOCAL_Z;
  solveTwoBoneArmIkInPlace(
    0,
    RIG_SHOULDER_LOCAL_Y,
    sZ,
    _arrestTargetLocal.x,
    _arrestTargetLocal.y,
    _arrestTargetLocal.z,
    RIG_UPPER_ARM_LEN,
    RIG_LOWER_ARM_LEN,
    _arrestIkScratch
  );
  const arm = side === 'left' ? rig.armL : rig.armR;
  const elbow = side === 'left' ? rig.elbowL : rig.elbowR;
  arm.rotation.x += (_arrestIkScratch.armRotX - arm.rotation.x) * w;
  // Shortest angle delta on yaw so blending never spins around
  let dy = _arrestIkScratch.armRotY - arm.rotation.y;
  while (dy > Math.PI) dy -= Math.PI * 2;
  while (dy < -Math.PI) dy += Math.PI * 2;
  arm.rotation.y += dy * w;
  arm.rotation.z += (_arrestIkScratch.armRotZ - arm.rotation.z) * w;
  elbow.rotation.y += (_arrestIkScratch.elbowRotY - elbow.rotation.y) * w;
  elbow.rotation.z += (_arrestIkScratch.elbowRotZ - elbow.rotation.z) * w;
}

/**
 * Animates both the arresting police officer and the detained player during
 * `foot_subdue` (face-to-face video choreography), `vehicle_pullout`, `handcuff`
 * (visible steel cuffs), and `shove_escape` (QTE break-free).
 */
export function applyCharacterPoliceArrestPose(
  rig: CharacterRig,
  role: 'player' | 'officer',
  mode: PoliceArrestMode,
  phase: PoliceArrestPhase,
  phase01: number,
  cuffsVisible = false,
  qteProgress = 0,
  vehicleKind?: VehicleKind
): void {
  const t = Math.max(0, Math.min(1, phase01));
  if (rig.pistolGroup) rig.pistolGroup.visible = false;
  if (rig.muzzleFlashMesh) rig.muzzleFlashMesh.visible = false;
  if (rig.handcuffsGroup) {
    rig.handcuffsGroup.visible = role === 'player' && (cuffsVisible || phase === 'handcuff');
  }

  const p =
    mode === 'foot_subdue'
      ? computeFootArrestPoseInPlace(role, phase, t, _footArrestPoseScratch, qteProgress)
      : computeVehicleArrestPoseInPlace(
          role,
          phase,
          t,
          _footArrestPoseScratch,
          qteProgress,
          vehicleKind
        );

  if (
    mode === 'vehicle_pullout' &&
    role === 'player' &&
    (phase === 'open_door' || phase === 'pull_out' || phase === 'shove_escape')
  ) {
    // Player remains seated inside driverSeatAnchor at exact driving height (y strictly 0!)
    rig.root.position.y = 0;
    rig.root.position.x = 0;
    rig.root.rotation.set(0, 0, 0);
  }

  rig.bodyPivot.position.set(p.bodyPosX, p.bodyPosY, 0);
  rig.bodyPivot.rotation.set(p.bodyRotX, p.bodyRotY, p.bodyRotZ);
  rig.headPivot.rotation.set(p.headRotX, p.headRotY, p.headRotZ);
  rig.legL.rotation.set(p.legLRotX, 0, p.legLRotZ);
  rig.legR.rotation.set(p.legRRotX, 0, p.legRRotZ);
  rig.kneeL.rotation.set(p.kneeLRotX, 0, p.kneeLRotZ);
  rig.kneeR.rotation.set(p.kneeRRotX, 0, p.kneeRRotZ);
  rig.armL.rotation.set(p.armLRotX, p.armLRotY, p.armLRotZ);
  rig.armR.rotation.set(p.armRRotX, p.armRRotY, p.armRRotZ);
  rig.elbowL.rotation.set(0, p.elbowLRotY, p.elbowLRotZ);
  rig.elbowR.rotation.set(0, p.elbowRRotY, p.elbowRRotZ);
  return;
}

/**
 * Applies real-time world-space 2-bone arm IK contact coupling between the
 * arresting officer standing at the open driver doorway and the seated player:
 * - `open_door` (t > 0.35): officer's hands grab the player's left shoulder & upper arm.
 * - `pull_out` (entire QTE): officer keeps both hands clamped on the player's left
 *   shoulder & left forearm/torso while pulling outward; player's left hand braces/pushes
 *   directly against the officer's chest/forearm.
 * - `shove_escape`: player's coiled left hand (and assisting right hand) blasts
 *   straight onto the officer's chest at impact time while officer flings arms wide.
 */
export function applyVehicleArrestContactIK(
  officerRig: CharacterRig,
  playerRig: CharacterRig,
  phase: PoliceArrestPhase,
  phase01: number,
  qteProgress = 0
): void {
  const t = Math.max(0, Math.min(1, phase01));
  const qte = Math.max(0, Math.min(1, qteProgress));
  if (phase !== 'open_door' && phase !== 'pull_out' && phase !== 'shove_escape') {
    return;
  }

  // Ensure exact world matrices for both rigs before computing hand->body targets
  officerRig.root.updateMatrixWorld(true);
  playerRig.root.updateMatrixWorld(true);

  if (phase === 'open_door') {
    const grabW = Math.max(0, Math.min(1, (t - 0.36) / 0.44));
    const smoothW = grabW * grabW * (3 - 2 * grabW);
    if (smoothW <= 0.001) return;

    // Officer left hand grabs player's left shoulder
    _arrestTargetWorld.set(0.02, 1.12, -0.27).applyMatrix4(playerRig.bodyPivot.matrixWorld);
    blendRigArmTowardWorldTarget(officerRig, 'left', _arrestTargetWorld, smoothW * 0.92);

    // Officer right hand grabs player's left upper arm / side of chest
    _arrestTargetWorld.set(0.14, 0.98, -0.25).applyMatrix4(playerRig.bodyPivot.matrixWorld);
    blendRigArmTowardWorldTarget(officerRig, 'right', _arrestTargetWorld, smoothW * 0.88);
    return;
  }

  if (phase === 'pull_out') {
    // Officer keeps BOTH hands tightly clamped onto player's left shoulder & forearm/collar
    const tugShift = 0.03 * Math.sin(t * Math.PI * 3.5);
    _arrestTargetWorld
      .set(0.02 + tugShift, 1.13, -0.27)
      .applyMatrix4(playerRig.bodyPivot.matrixWorld);
    blendRigArmTowardWorldTarget(officerRig, 'left', _arrestTargetWorld, 0.96);

    _arrestTargetWorld
      .set(0.18 + tugShift * 0.5, 0.99, -0.26)
      .applyMatrix4(playerRig.bodyPivot.matrixWorld);
    blendRigArmTowardWorldTarget(officerRig, 'right', _arrestTargetWorld, 0.94);

    // Player's left hand physically pushes/braces directly onto the officer's chest/shoulder
    const pushW = 0.62 + 0.36 * qte;
    _arrestTargetWorld
      .set(0.16, 1.02 + 0.05 * qte, 0.08)
      .applyMatrix4(officerRig.bodyPivot.matrixWorld);
    blendRigArmTowardWorldTarget(playerRig, 'left', _arrestTargetWorld, pushW);
    return;
  }

  // 'shove_escape': player's left hand (and right assisting hand) blast DIRECTLY onto officer's chest!
  if (t < 0.22) {
    // Officer briefly still has hold on player's shoulder as player coils inside seat
    const holdRem = 1 - t / 0.22;
    _arrestTargetWorld.set(0.04, 1.11, -0.28).applyMatrix4(playerRig.bodyPivot.matrixWorld);
    blendRigArmTowardWorldTarget(officerRig, 'left', _arrestTargetWorld, holdRem * 0.85);
    _arrestTargetWorld.set(0.15, 0.98, -0.26).applyMatrix4(playerRig.bodyPivot.matrixWorld);
    blendRigArmTowardWorldTarget(officerRig, 'right', _arrestTargetWorld, holdRem * 0.80);
    return;
  }

  let shoveW = 0;
  if (t < 0.32) {
    const u = (t - 0.22) / 0.10;
    shoveW = u * u * (3 - 2 * u);
  } else if (t < 0.58) {
    const u = (t - 0.32) / 0.26;
    shoveW = 1 - u * u * (3 - 2 * u);
  }
  if (shoveW > 0.001) {
    // Officer chest center-front (vest surface!)
    _arrestTargetWorld.set(0.16, 1.02, -0.05).applyMatrix4(officerRig.bodyPivot.matrixWorld);
    blendRigArmTowardWorldTarget(playerRig, 'left', _arrestTargetWorld, shoveW * 0.98);
    // Right hand drives across chest slightly to assist the two-hand shove out the door
    _arrestTargetWorld.set(0.14, 0.98, 0.10).applyMatrix4(officerRig.bodyPivot.matrixWorld);
    blendRigArmTowardWorldTarget(playerRig, 'right', _arrestTargetWorld, shoveW * 0.42);
  }
}

/**
 * Animates police officers exiting their patrol car, taking low cover behind open doors,
 * or climbing back in and pulling the door shut.
 */
export function applyCharacterPoliceDoorPose(
  rig: CharacterRig,
  phase: 'exiting_open' | 'exiting_step' | 'cover' | 'entering_step' | 'entering_close',
  phase01: number,
  side: 'left' | 'right'
): void {
  const t = Math.max(0, Math.min(1, phase01));
  const ease = t * t * (3 - 2 * t);
  const sideSign = side === 'left' ? -1 : 1;

  if (phase === 'exiting_open' || phase === 'entering_close') {
    const reaching = phase === 'exiting_open' ? ease : 1 - ease;
    rig.bodyPivot.position.set(0, -0.52, 0);
    rig.bodyPivot.rotation.set(0, sideSign * 0.18 * reaching, 0);
    rig.legL.rotation.set(0, 0, 1.15);
    rig.legR.rotation.set(0, 0, 1.15);
    rig.kneeL.rotation.set(0, 0, -1.1);
    rig.kneeR.rotation.set(0, 0, -1.1);
    rig.armL.rotation.set(0.15, 0, side === 'left' ? 1.18 * reaching : 0.72);
    rig.armR.rotation.set(-0.15, 0, side === 'right' ? 1.18 * reaching : 0.72);
    if (rig.pistolGroup) rig.pistolGroup.visible = false;
    return;
  }

  if (phase === 'exiting_step' || phase === 'entering_step') {
    const sitRem = phase === 'exiting_step' ? 1 - ease : ease;
    const stepWave = Math.sin(t * Math.PI);
    rig.bodyPivot.position.set(0, -0.44 * sitRem, 0);
    rig.bodyPivot.rotation.set(0.08 * stepWave, sideSign * 0.25 * sitRem, 0.16 * stepWave);
    rig.legL.rotation.set(0, 0, 1.05 * sitRem + 0.35 * stepWave);
    rig.legR.rotation.set(0, 0, 1.05 * sitRem - 0.32 * stepWave);
    rig.kneeL.rotation.set(0, 0, -0.95 * sitRem);
    rig.kneeR.rotation.set(0, 0, -0.95 * sitRem);
    rig.armL.rotation.set(0.12 * sitRem, 0, 0.92 * sitRem + 0.35 * stepWave);
    rig.armR.rotation.set(-0.12 * sitRem, 0, 0.92 * sitRem + 0.35 * stepWave);
    if (rig.pistolGroup) rig.pistolGroup.visible = phase === 'exiting_step' && t > 0.65;
    return;
  }

  // 'cover': crouched low behind the swung-open steel door aiming over the window frame
  rig.bodyPivot.position.set(0, -0.26, 0);
  rig.bodyPivot.rotation.set(0, 0, 0.16);
  rig.headPivot.rotation.set(0, 0, -0.10);
  rig.legL.rotation.set(0, 0, 0.42);
  rig.legR.rotation.set(0, 0, -0.36);
  rig.kneeL.rotation.set(0, 0, -0.68);
  rig.kneeR.rotation.set(0, 0, -0.58);
  rig.armL.rotation.set(0.24, 0, 1.24);
  rig.armR.rotation.set(-0.24, 0, 1.48);
  rig.elbowL.rotation.set(0, 0, 0.38);
  rig.elbowR.rotation.set(0, 0, 0.08);
  if (rig.pistolGroup) rig.pistolGroup.visible = true;
}

export function applyEjectedDriverPose(
  rig: CharacterRig,
  pitchRad: number,
  flailPhase: number
): void {
  rig.bodyPivot.position.set(0, 0, 0);
  rig.bodyPivot.rotation.set(0, 0, -pitchRad);
  const f = Math.sin(flailPhase);
  rig.legL.rotation.set(0, 0, f * 0.65);
  rig.legR.rotation.set(0, 0, -f * 0.65);
  rig.armL.rotation.set(0.2, 0, 0.9 + f * 0.6);
  rig.armR.rotation.set(-0.2, 0, 0.9 - f * 0.6);
}

/**
 * Applies ballistic airborne tumble or ground-slide knockdown pose for ejected motorcycle riders.
 */
export function applyCharacterKnockdownPose(
  rig: CharacterRig,
  pitchRad: number,
  rollRad: number,
  flailPhase: number,
  airborne: boolean,
  verticalY: number
): void {
  if (airborne) {
    rig.bodyPivot.position.set(0, 0.22, 0);
    rig.bodyPivot.rotation.set(rollRad * 0.45, 0, -Math.min(Math.PI * 0.65, pitchRad + 0.35));
    const f = Math.sin(flailPhase);
    rig.legL.rotation.set(0.18 * f, 0, 0.5 + f * 0.65);
    rig.legR.rotation.set(-0.18 * f, 0, -0.35 - f * 0.65);
    rig.armL.rotation.set(0.28, 0, 1.35 + f * 0.7);
    rig.armR.rotation.set(-0.28, 0, 1.35 - f * 0.7);
  } else {
    rig.bodyPivot.position.set(0, 0.2, 0);
    rig.bodyPivot.rotation.set(0.15 * Math.sin(rollRad), 0, -Math.PI * 0.48);
    rig.legL.rotation.set(0.12, 0, 0.18);
    rig.legR.rotation.set(-0.12, 0, -0.14);
    rig.armL.rotation.set(0.35, 0, 0.85);
    rig.armR.rotation.set(-0.35, 0, 0.55);
  }
}

const _climbPoseScratch = createCharacterRunPoseScratch();

/**
 * Applies the height-aware procedural climb/mantle/vault pose onto a character rig.
 */
export function applyCharacterClimbPose(
  rig: CharacterRig,
  climb: ClimbState,
  dynamics?: ClimbDynamicsState
): void {
  if (rig.pistolGroup) rig.pistolGroup.visible = false;
  if (rig.muzzleFlashMesh) rig.muzzleFlashMesh.visible = false;
  const p = computeCharacterClimbPoseInPlace(climb, _climbPoseScratch);
  if (dynamics) {
    applyClimbDynamicsToPose(p, climb, dynamics);
  }
  rig.bodyPivot.position.set(0, p.bodyPosY, 0);
  rig.bodyPivot.rotation.set(p.bodyRotX, p.bodyRotY, p.bodyRotZ);
  rig.headPivot.rotation.set(p.headRotX, p.headRotY, p.headRotZ);
  rig.legL.rotation.set(p.legLRotX, 0, p.legLRotZ);
  rig.legR.rotation.set(p.legRRotX, 0, p.legRRotZ);
  rig.kneeL.rotation.set(p.kneeLRotX, 0, p.kneeLRotZ);
  rig.kneeR.rotation.set(p.kneeRRotX, 0, p.kneeRRotZ);
  rig.armL.rotation.set(p.armLRotX, 0, p.armLRotZ);
  rig.armR.rotation.set(p.armRRotX, 0, p.armRRotZ);
  rig.elbowL.rotation.set(0, p.elbowLRotY, p.elbowLRotZ);
  rig.elbowR.rotation.set(0, p.elbowRRotY, p.elbowRRotZ);
}

/**
 * Animates treading water (upright sculling) blending smoothly into prone freestyle crawl
 * with alternating overhead arm strokes, elbow bend, body roll, and flutter kicks.
 */
export function applyCharacterSwimPose(
  rig: CharacterRig,
  swimPhase: number,
  movingRatio: number,
  timeSec: number
): void {
  if (rig.pistolGroup) rig.pistolGroup.visible = false;
  if (rig.muzzleFlashMesh) rig.muzzleFlashMesh.visible = false;

  const moveBlend = Math.max(0, Math.min(1, movingRatio));
  const bob = Math.sin(timeSec * 3.1) * 0.045 * (1 - 0.5 * moveBlend);
  const bodyRoll = Math.sin(swimPhase) * 0.16 * moveBlend;

  rig.bodyPivot.position.set(0, 0.92 * moveBlend + bob, 0);
  rig.bodyPivot.rotation.set(bodyRoll, 0, -0.10 - 1.15 * moveBlend);
  rig.headPivot.rotation.set(-bodyRoll * 0.55, 0, 0.06 + 0.56 * moveBlend);

  const treadL = Math.sin(swimPhase);
  const treadR = Math.sin(swimPhase + Math.PI);
  const treadArmOut = 0.46;
  const crawlArmSweepL = swimPhase;
  const crawlArmSweepR = swimPhase + Math.PI;

  const strokeL =
    (0.45 + treadL * 0.35) * (1 - moveBlend) +
    (Math.PI * 0.5 + Math.cos(crawlArmSweepL) * 1.18) * moveBlend;
  const strokeR =
    (0.45 + treadR * 0.35) * (1 - moveBlend) +
    (Math.PI * 0.5 + Math.cos(crawlArmSweepR) * 1.18) * moveBlend;

  const flareL =
    treadArmOut * (1 - moveBlend) + (0.26 + Math.max(0, Math.sin(crawlArmSweepL)) * 0.38) * moveBlend;
  const flareR =
    -treadArmOut * (1 - moveBlend) - (0.26 + Math.max(0, Math.sin(crawlArmSweepR)) * 0.38) * moveBlend;

  rig.armL.rotation.set(flareL, 0, strokeL);
  rig.armR.rotation.set(flareR, 0, strokeR);
  rig.elbowL.rotation.set(0, 0, 0.35 + Math.max(0, Math.sin(crawlArmSweepL)) * 0.65 * moveBlend);
  rig.elbowR.rotation.set(0, 0, 0.35 + Math.max(0, Math.sin(crawlArmSweepR)) * 0.65 * moveBlend);

  const kickAmp = 0.28 + 0.38 * moveBlend;
  const kickWave = Math.sin(swimPhase * 1.8);
  rig.legL.rotation.set(0, 0, -0.08 + kickWave * kickAmp);
  rig.legR.rotation.set(0, 0, -0.08 - kickWave * kickAmp);
  rig.kneeL.rotation.set(0, 0, -0.22 - Math.max(0, -kickWave) * 0.28);
  rig.kneeR.rotation.set(0, 0, -0.22 - Math.max(0, kickWave) * 0.28);
}

/**
 * Renders full Euphoria-style articulated active-balance stumble, airborne reflexive bracing,
 * spring-damper limb tumble/splay, independent neck/head whiplash, and smooth crouch get-up.
 */
// Zero-GC scratch helper for exact Euler('XYZ') foot grounding in applyCharacterEuphoriaPose
const _euphEuler = new THREE.Euler(0, 0, 0, 'XYZ');
const _euphKneeVec = new THREE.Vector3();
const _euphFootVec = new THREE.Vector3();

function computeStumbleFootY(
  zOff: number,
  legRoll: number,
  legYaw: number,
  legPitch: number,
  kneeBend: number,
  torsoRoll: number,
  torsoTwist: number,
  torsoPitch: number
): number {
  _euphEuler.set(legRoll, legYaw, legPitch, 'XYZ');
  _euphKneeVec.set(0, -0.28, 0).applyEuler(_euphEuler);
  _euphFootVec.set(0, -0.28, 0);
  _euphFootVec.set(
    -_euphFootVec.y * Math.sin(kneeBend),
    _euphFootVec.y * Math.cos(kneeBend),
    0
  ).applyEuler(_euphEuler);
  _euphFootVec.add(_euphKneeVec);
  _euphFootVec.y += 0.62;
  _euphFootVec.z += zOff;
  _euphEuler.set(torsoRoll, torsoTwist, torsoPitch, 'XYZ');
  _euphFootVec.applyEuler(_euphEuler);
  return _euphFootVec.y;
}

export function applyCharacterEuphoriaPose(
  rig: CharacterRig,
  e: EuphoriaBodyState
): void {
  if (rig.pistolGroup) rig.pistolGroup.visible = false;
  if (rig.muzzleFlashMesh) rig.muzzleFlashMesh.visible = false;

  if (e.phase === 'stumble') {
    const instab = e.stumbleInstability;
    const stride = Math.sin(e.stumblePhase);
    // Natural bent knees on catch-steps & buckling recoil (negative Z bends knee backward)
    const fallbackKneeL = -(0.2 + Math.max(0, -stride) * 0.44 + Math.abs(e.torsoPitch) * 0.32) * instab;
    const fallbackKneeR = -(0.2 + Math.max(0, stride) * 0.44 + Math.abs(e.torsoPitch) * 0.32) * instab;
    const kneeLVal = Math.max(-1.45, Math.min(0, e.kneeLBend ?? fallbackKneeL));
    const kneeRVal = Math.max(-1.45, Math.min(0, e.kneeRBend ?? fallbackKneeR));

    // Counter-rotate thighs on ALL 3 axes against bodyPivot so only the upper torso recoils/twists!
    const effLegLPitch = Math.max(-1.05, Math.min(1.25, e.legLPitch - e.torsoPitch * 0.92));
    const effLegRPitch = Math.max(-1.05, Math.min(1.25, e.legRPitch - e.torsoPitch * 0.92));
    const effLegLRoll = Math.max(-0.62, Math.min(0.62, e.legLRoll - e.torsoRoll * 0.92));
    const effLegRRoll = Math.max(-0.62, Math.min(0.62, e.legRRoll - e.torsoRoll * 0.92));
    const effLegYaw = -e.torsoTwist * 0.95;

    const minFootY = Math.min(
      computeStumbleFootY(-0.12, effLegLRoll, effLegYaw, effLegLPitch, kneeLVal, e.torsoRoll, e.torsoTwist, e.torsoPitch),
      computeStumbleFootY(0.12, effLegRRoll, effLegYaw, effLegRPitch, kneeRVal, e.torsoRoll, e.torsoTwist, e.torsoPitch)
    );
    const swayZ = e.impactSide * 0.015 * instab + Math.cos(e.stumblePhase) * 0.012 * instab;
    rig.bodyPivot.position.set(0, 0.04 - minFootY, swayZ);
    rig.bodyPivot.rotation.set(e.torsoRoll, e.torsoTwist, e.torsoPitch);
    rig.headPivot.rotation.set(e.headRoll, e.headYaw, e.headPitch);

    rig.armL.rotation.set(e.armLRoll, e.armLYaw ?? 0, e.armLPitch);
    rig.armR.rotation.set(e.armRRoll, e.armRYaw ?? 0, e.armRPitch);
    rig.legL.rotation.set(effLegLRoll, effLegYaw, effLegLPitch);
    rig.legR.rotation.set(effLegRRoll, effLegYaw, effLegRPitch);
    rig.kneeL.rotation.set(0, 0, kneeLVal);
    rig.kneeR.rotation.set(0, 0, kneeRVal);

    // Natural bent elbows during wound clutching & counterbalance windmilling (positive Z bends elbow forward)
    const woundedL = e.impactSide < 0 ? 0.52 : 0.16;
    const woundedR = e.impactSide > 0 ? 0.52 : 0.16;
    const fallbackElbowL = (0.34 + woundedL + Math.max(0, stride) * 0.32) * instab;
    const fallbackElbowR = (0.34 + woundedR + Math.max(0, -stride) * 0.32) * instab;
    rig.elbowL.rotation.set(0, 0, Math.min(1.75, Math.max(0, e.elbowLBend ?? fallbackElbowL)));
    rig.elbowR.rotation.set(0, 0, Math.min(1.75, Math.max(0, e.elbowRBend ?? fallbackElbowR)));
    return;
  }

  if (e.phase === 'getup') {
    const t = e.getupProgress;
    const smooth = t * t * (3 - 2 * t);
    const crouchDip = Math.sin(smooth * Math.PI) * 0.18;
    rig.bodyPivot.position.set(0, 0.22 * (1 - smooth) - crouchDip, 0);
  } else {
    // Lying/airborne torso height lifts cleanly above asphalt so head/shoulders never clip underground
    const flatBlend = Math.min(1, Math.abs(Math.sin(e.torsoPitch)));
    rig.bodyPivot.position.set(0, 0.22 * flatBlend, 0);
  }

  rig.bodyPivot.rotation.set(e.torsoRoll, e.torsoTwist, e.torsoPitch);
  rig.headPivot.rotation.set(e.headRoll, e.headYaw, e.headPitch);

  rig.armL.rotation.set(e.armLRoll, e.armLYaw ?? 0, e.armLPitch);
  rig.armR.rotation.set(e.armRRoll, e.armRYaw ?? 0, e.armRPitch);
  rig.legL.rotation.set(e.legLRoll, 0, e.legLPitch);
  rig.legR.rotation.set(e.legRRoll, 0, e.legRPitch);
  if (e.phase === 'airborne' || e.phase === 'tumble' || e.phase === 'settled') {
    // Organic asymmetric bent elbows & knees during fall/ground rest (never stiff straight planks!)
    rig.elbowL.rotation.set(0, 0, 0.58 + (e.braceAmount * 0.35));
    rig.elbowR.rotation.set(0, 0, 0.42 + (e.braceAmount * 0.42));
    rig.kneeL.rotation.set(0, 0, -0.34 - (e.braceAmount * 0.28));
    rig.kneeR.rotation.set(0, 0, -0.22 - (e.braceAmount * 0.36));
  } else {
    rig.elbowL.rotation.set(0, 0, e.phase === 'getup' ? 0.45 * Math.sin(e.getupProgress * Math.PI) : 0);
    rig.elbowR.rotation.set(0, 0, e.phase === 'getup' ? 0.45 * Math.sin(e.getupProgress * Math.PI) : 0);
    rig.kneeL.rotation.set(0, 0, e.phase === 'getup' ? -0.55 * Math.sin(e.getupProgress * Math.PI) : 0);
    rig.kneeR.rotation.set(0, 0, e.phase === 'getup' ? -0.35 * Math.sin(e.getupProgress * Math.PI) : 0);
  }
}

// Pre-allocated zero-GC scratch math for 12-node 3D ragdoll skeletal skinning
const _rgFrame = {
  chestX: 0,
  chestY: 0,
  chestZ: 0,
  upX: 0,
  upY: 1,
  upZ: 0,
  rightX: 0,
  rightY: 0,
  rightZ: 1,
  fwdX: 1,
  fwdY: 0,
  fwdZ: 0,
};
const _rgMat4 = new THREE.Matrix4();
const _rgVecFwd = new THREE.Vector3();
const _rgVecUp = new THREE.Vector3();
const _rgVecRight = new THREE.Vector3();
const _rgQuatTorso = new THREE.Quaternion();
const _rgQuatTorsoInv = new THREE.Quaternion();
const _rgQuatParentWorld = new THREE.Quaternion();
const _rgQuatParentWorldInv = new THREE.Quaternion();
const _rgDir = new THREE.Vector3();
const _rgUnitUp = new THREE.Vector3(0, 1, 0);
const _rgUnitDown = new THREE.Vector3(0, -1, 0);

function orientBoneFromWorldVec(
  bone: THREE.Object3D,
  parentWorldInv: THREE.Quaternion,
  restAxis: THREE.Vector3,
  dx: number,
  dy: number,
  dz: number
): void {
  const len = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(len) || len < 1e-5) {
    bone.quaternion.identity();
    return;
  }
  _rgDir.set(dx / len, dy / len, dz / len).applyQuaternion(parentWorldInv).normalize();
  // Guard exact 180-degree opposite vector so setFromUnitVectors stays smooth & NaN-free
  if (_rgDir.dot(restAxis) < -0.9995) {
    bone.quaternion.setFromAxisAngle(_rgVecRight.set(0, 0, 1), Math.PI);
  } else {
    bone.quaternion.setFromUnitVectors(restAxis, _rgDir);
  }
}

/**
 * Drives EVERY bone of `CharacterRig` (pelvis/torso, neck/head, upperArms, forearms/elbows,
 * thighs, shins/knees) directly from the live 12-node 3D Verlet ragdoll world coordinates.
 * Zero GC allocations per frame; handles both full ragdoll physics and smooth zero-snap get-up.
 */
export function applyCharacterRagdollPose(rig: CharacterRig, r: RagdollState): void {
  const pos = r.pos;
  const pelX = pos[RN_PELVIS * 3];
  const pelY = pos[RN_PELVIS * 3 + 1];
  const pelZ = pos[RN_PELVIS * 3 + 2];
  if (!Number.isFinite(pelX) || !Number.isFinite(pelY) || !Number.isFinite(pelZ)) {
    return;
  }

  // Root sits directly at world PELVIS with identity rotation so all 3D bone vectors map 1:1
  rig.root.position.set(pelX, pelY, pelZ);
  rig.root.rotation.set(0, 0, 0);
  if (rig.ankleL) rig.ankleL.rotation.set(0, 0, 0);
  if (rig.ankleR) rig.ankleR.rotation.set(0, 0, 0);
  if (rig.pistolGroup) rig.pistolGroup.visible = false;
  if (rig.muzzleFlashMesh) rig.muzzleFlashMesh.visible = false;
  if (rig.molotovGroup) rig.molotovGroup.visible = false;
  if (rig.grenadeGroup) rig.grenadeGroup.visible = false;

  const f = computeRagdollTorsoFrameInPlace(pos, _rgFrame);

  // Build exact 3D torso orientation quaternion from orthonormal basis [fwd (+X), up (+Y), right (+Z)]
  _rgVecFwd.set(f.fwdX, f.fwdY, f.fwdZ);
  _rgVecUp.set(f.upX, f.upY, f.upZ);
  _rgVecRight.set(f.rightX, f.rightY, f.rightZ);
  _rgMat4.makeBasis(_rgVecFwd, _rgVecUp, _rgVecRight);
  _rgQuatTorso.setFromRotationMatrix(_rgMat4);
  _rgQuatTorsoInv.copy(_rgQuatTorso).invert();

  // Align bodyPivot so its local pelvis point (0, 0.66, 0) coincides with world PELVIS (0, 0, 0 in root)
  rig.bodyPivot.quaternion.copy(_rgQuatTorso);
  rig.bodyPivot.position.set(0, -0.66, 0).applyQuaternion(_rgQuatTorso);

  // Ensure standard limb socket positions on torso
  rig.armL.position.set(0, 1.18, -0.29);
  rig.armR.position.set(0, 1.18, 0.29);
  rig.legL.position.set(0, 0.62, -0.12);
  rig.legR.position.set(0, 0.62, 0.12);

  // 1) Head / neck orientation toward simulated HEAD particle
  const neckBaseX = f.chestX + f.upX * 0.06;
  const neckBaseY = f.chestY + f.upY * 0.06;
  const neckBaseZ = f.chestZ + f.upZ * 0.06;
  orientBoneFromWorldVec(
    rig.headPivot,
    _rgQuatTorsoInv,
    _rgUnitUp,
    pos[RN_HEAD * 3] - neckBaseX,
    pos[RN_HEAD * 3 + 1] - neckBaseY,
    pos[RN_HEAD * 3 + 2] - neckBaseZ
  );

  // 2) Left arm (upper arm -> elbow -> hand)
  orientBoneFromWorldVec(
    rig.armL,
    _rgQuatTorsoInv,
    _rgUnitDown,
    pos[RN_ELBOW_L * 3] - pos[RN_SHOULDER_L * 3],
    pos[RN_ELBOW_L * 3 + 1] - pos[RN_SHOULDER_L * 3 + 1],
    pos[RN_ELBOW_L * 3 + 2] - pos[RN_SHOULDER_L * 3 + 2]
  );
  _rgQuatParentWorld.multiplyQuaternions(_rgQuatTorso, rig.armL.quaternion);
  _rgQuatParentWorldInv.copy(_rgQuatParentWorld).invert();
  orientBoneFromWorldVec(
    rig.elbowL,
    _rgQuatParentWorldInv,
    _rgUnitDown,
    pos[RN_HAND_L * 3] - pos[RN_ELBOW_L * 3],
    pos[RN_HAND_L * 3 + 1] - pos[RN_ELBOW_L * 3 + 1],
    pos[RN_HAND_L * 3 + 2] - pos[RN_ELBOW_L * 3 + 2]
  );

  // 3) Right arm (upper arm -> elbow -> hand)
  orientBoneFromWorldVec(
    rig.armR,
    _rgQuatTorsoInv,
    _rgUnitDown,
    pos[RN_ELBOW_R * 3] - pos[RN_SHOULDER_R * 3],
    pos[RN_ELBOW_R * 3 + 1] - pos[RN_SHOULDER_R * 3 + 1],
    pos[RN_ELBOW_R * 3 + 2] - pos[RN_SHOULDER_R * 3 + 2]
  );
  _rgQuatParentWorld.multiplyQuaternions(_rgQuatTorso, rig.armR.quaternion);
  _rgQuatParentWorldInv.copy(_rgQuatParentWorld).invert();
  orientBoneFromWorldVec(
    rig.elbowR,
    _rgQuatParentWorldInv,
    _rgUnitDown,
    pos[RN_HAND_R * 3] - pos[RN_ELBOW_R * 3],
    pos[RN_HAND_R * 3 + 1] - pos[RN_ELBOW_R * 3 + 1],
    pos[RN_HAND_R * 3 + 2] - pos[RN_ELBOW_R * 3 + 2]
  );

  // 4) Left leg (hip -> knee -> foot)
  const hipLX = pelX - f.upX * 0.04 - f.rightX * 0.12;
  const hipLY = pelY - f.upY * 0.04 - f.rightY * 0.12;
  const hipLZ = pelZ - f.upZ * 0.04 - f.rightZ * 0.12;
  orientBoneFromWorldVec(
    rig.legL,
    _rgQuatTorsoInv,
    _rgUnitDown,
    pos[RN_KNEE_L * 3] - hipLX,
    pos[RN_KNEE_L * 3 + 1] - hipLY,
    pos[RN_KNEE_L * 3 + 2] - hipLZ
  );
  _rgQuatParentWorld.multiplyQuaternions(_rgQuatTorso, rig.legL.quaternion);
  _rgQuatParentWorldInv.copy(_rgQuatParentWorld).invert();
  orientBoneFromWorldVec(
    rig.kneeL,
    _rgQuatParentWorldInv,
    _rgUnitDown,
    pos[RN_FOOT_L * 3] - pos[RN_KNEE_L * 3],
    pos[RN_FOOT_L * 3 + 1] - pos[RN_KNEE_L * 3 + 1],
    pos[RN_FOOT_L * 3 + 2] - pos[RN_KNEE_L * 3 + 2]
  );

  // 5) Right leg (hip -> knee -> foot)
  const hipRX = pelX - f.upX * 0.04 + f.rightX * 0.12;
  const hipRY = pelY - f.upY * 0.04 + f.rightY * 0.12;
  const hipRZ = pelZ - f.upZ * 0.04 + f.rightZ * 0.12;
  orientBoneFromWorldVec(
    rig.legR,
    _rgQuatTorsoInv,
    _rgUnitDown,
    pos[RN_KNEE_R * 3] - hipRX,
    pos[RN_KNEE_R * 3 + 1] - hipRY,
    pos[RN_KNEE_R * 3 + 2] - hipRZ
  );
  _rgQuatParentWorld.multiplyQuaternions(_rgQuatTorso, rig.legR.quaternion);
  _rgQuatParentWorldInv.copy(_rgQuatParentWorld).invert();
  orientBoneFromWorldVec(
    rig.kneeR,
    _rgQuatParentWorldInv,
    _rgUnitDown,
    pos[RN_FOOT_R * 3] - pos[RN_KNEE_R * 3],
    pos[RN_FOOT_R * 3 + 1] - pos[RN_KNEE_R * 3 + 1],
    pos[RN_FOOT_R * 3 + 2] - pos[RN_KNEE_R * 3 + 2]
  );
}
