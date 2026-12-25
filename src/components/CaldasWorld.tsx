import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { hudStore, INITIAL_HUD, hudSnapshotsEqual, useHudSelector } from '../game/hudStore';
import { GameEngine } from '../engine/GameEngine';
import { InputController } from '../engine/inputController';
import * as THREE from 'three';
import { createOutdoorEnvironmentCubemaps } from '../game3d/environmentCubemap3d';
import { GameAudio, computeSirenSpatialMix } from '../game/audio';
import { getActiveMap } from '../game/activeMap';
import type { RoadInspectorHit } from '../game3d/AburraStreamingWorld';
import { LabModeController, type LabUiSnapshot } from '../game3d/LabModeController';
import { LabModeOverlay } from './LabModeOverlay';
import { INVARIANT_COLORS, type InvariantId } from '../world/streaming/redVialAudit';
import {
  elevationMetersAtXZ,
  findNearestRoadNode,
  findNearestDrivableSegmentXZ,
  findShortestRoadPath,
  getRoadNameAtXZ,
  getSectorName,
  getSurfaceAtXZ,
  getTerrainSlopeXZInPlace,
  getWaterStateAtXZ,
  groundHeightAtXZ,
  haversineMeters,
  isLineBlockedByBuildingXZ,
  latLngToMetersXZ,
  latToZ,
  lngToX,
  metersXZToLatLng,
  queryStaticCollidersNear,
  surfaceHeightAtXZ,
  xToLng,
  zToLat,
} from '../game/geo';
import {
  computeDualHeadlightPosesInPlace,
  computeIndependentWheelAndChassisPoseInPlace,
  computeTaillightEmitterPosesInPlace,
  computeWheelVisualHubY,
  createDualHeadlightEmitterSetScratch,
  createIndependentVehiclePoseScratch,
  createTaillightEmitterSetScratch,
  getVehicleChassisSpec,
  getVehicleHullBounds,
} from '../game/vehicleSuspension';
import { buildGpsRoute } from '../game/gps';
import {
  exitVehicle,
  findNearestStealableVehicle,
  findOutOfViewPoliceSpawn,
  normalizeAngle,
  pushPointOutOfWorld,
  resolveCollisions,
  stepPedestrians,
  stepPlayerOnFoot,
  stepPoliceDisembark,
  stepPolicePursuitAndEscape,
  stepTrafficAI,
  stepVehiclePhysics,
  stepWantedDecay,
} from '../game/physics';
import {
  createSpeechBubblePool,
  selectVisibleSpeechBubbles,
  setPedReactionDialogue,
  triggerAimedWeaponPanic,
  type SpeechBubbleCandidate,
} from '../game/pedDialogue';
import {
  classifySpectatorAnimMood,
  triggerExplosionFear,
  triggerFightSpectators,
  triggerGunshotFear,
} from '../game/npcFear';
import {
  createMeleeCombatState,
  enterMeleeCombatStance,
  MELEE_PUNCH_SWING_DURATION_SEC,
  registerPlayerPunch,
  stepMeleeCombatState,
} from '../game/meleeCombat';
import { triggerMotoCrashEjection } from '../game/vehicleImpactPhysics';
import { computeGamepadMotoPitchInput } from '../game/motoPhysics';
import { triggerRagdoll } from '../game/ragdollPhysics';
import {
  createInitialTrafficSignalPoles,
  stepTrafficSignalPoles,
  stepVehicleTrafficPoleCollisions,
  type TrafficSignalPole,
} from '../game/trafficSignalPoles';
import {
  startHijackSequence,
  stepHijackSequence,
  type HijackSequenceState,
} from '../game/hijack';
import {
  canPlayerBoardVehicle,
  startVehicleApproach,
  stepVehicleApproach,
  type VehicleApproachState,
} from '../game/vehicleApproach';
import {
  resetVehiclePanelDamage,
  resolveVehicleDoorCollisions,
  stepVehicleDoorPhysics,
  stepVehicleHoodTrunkPhysics,
} from '../game/vehiclePanelDamage';
import {
  startVehicleExit,
  stepVehicleExitSequence,
  type VehicleExitSequenceState,
} from '../game/vehicleExit';
import {
  findArrestingOfficerInReach,
  registerArrestQtePress,
  startPoliceArrestSequence,
  stepPlayerArrestCooldown,
  stepPoliceArrestSequence,
  ARREST_QTE_DURATION_SEC,
  type PoliceArrestSequenceState,
} from '../game/policeArrest';
import {
  POLICE_ENTER_CLOSE_DUR_SEC,
  POLICE_ENTER_STEP_DUR_SEC,
  POLICE_EXIT_OPEN_DUR_SEC,
  POLICE_EXIT_STEP_DUR_SEC,
  rollPoliceCrewCount,
} from '../game/policeCrew';
import {
  stepBurningVehicles,
  VEHICLE_FIRE_DURATION_SEC,
} from '../game/vehicleFireExplosion';
import { getActiveOutskirtsRamps, regenerateActiveOutskirtsRamps } from '../game/ramps';
import type {
  CaldasPlace,
  CameraPreset,
  CustomWaypoint,
  DrivingSurface,
  GamePhase,
  HudSnapshot,
  InputSnapshot,
  LatLng,
  Pedestrian,
  PlayerState,
  Vehicle,
  VehicleBannerInfo,
  WeaponId,
  WeatherState,
  WeatherTransitionMode,
  WeatherType,
  ZoneBannerInfo,
} from '../game/types';
import {
  createInitialWeather,
  cycleWeather,
  getWeatherModifiers,
  getWeatherTransitionProgress,
  isActiveWeatherType,
  isNightSolarHour,
  isWeatherAllowedAtHour,
  mapWeatherToTimeOfDay,
  startWeatherTransition,
  stepWeather,
  WEATHER_LABELS,
} from '../game/weather';
import { computeSolarLightingState } from '../game/solarLighting';
import {
  createInitialPedestrians,
  createInitialPlayer,
  createInitialVehicles,
  PLAYER_MAX_HP,
  VEHICLE_SPECS,
} from '../game/worldInit';
import {
  createChaseCameraState,
  createExplosionCameraFeedback,
  stepChaseCamera,
  stepExplosionCameraFeedback,
  triggerExplosionCameraFeedback,
  type ChaseCameraState,
  type ExplosionCameraFeedbackState,
} from '../game/camera';
import {
  computeVehicleSurfaceRumble,
  createGamepadEdgeTracker,
  decodeGamepad,
  detectGamepadProfile,
  getGamepadDisplayName,
  getGamepadInputLabel,
  isGamepadInputEdge,
  isGamepadInputHeld,
  isGamepadLiveInput,
  selectActiveGamepad,
  shouldAllowGamepadRumble,
  stepGamepadEdges,
  triggerGamepadRumble,
  type GamepadProfile,
} from '../game/gamepad';
import {
  clearGamepadMenuFocus,
  createGamepadMenuRepeater,
  dispatchGamepadMenuEvent,
  ensureDefaultGamepadFocus,
  stepGamepadMenuNav,
} from '../game/gamepadMenu';
import {
  GRENADE_INITIAL_AMMO,
  GRENADE_MAX_AMMO,
  GRENADE_THROW_COOLDOWN_SEC,
  MOLOTOV_INITIAL_AMMO,
  MOLOTOV_MAX_AMMO,
  MOLOTOV_THROW_COOLDOWN_SEC,
  computeMolotovThrowLaunch,
  createMolotovArcPreviewScratch,
  sampleMolotovTrajectoryArcInPlace,
  spawnMolotovProjectile,
  stepMolotovSystem,
  type MolotovArcPreview,
  type MolotovFireZone,
  type MolotovProjectile,
  type ThrowableKind,
} from '../game/molotov';
import {
  PISTOL_COOLDOWN_SEC,
  PISTOL_MAG_SIZE,
  PISTOL_MAX_RANGE_M,
  PISTOL_RELOAD_SEC,
  QUICK_WEAPON_BADGE_SEC,
  applyUnarmedMeleeAttack,
  applyWeaponShotImpact,
  castWeaponRay,
  computeGameplayTimeScale,
  cycleNextWeapon,
  isThrowableWeapon,
  resolveHipFireShot,
  selectWeaponFromWheelVector,
  toggleThrowableWeapon,
  type ScreenCameraBasis,
} from '../game/weapons';
import {
  computeLocomotionGaitInPlace,
  createLocomotionGaitScratch,
  type CharacterLocomotionHint,
} from '../game/characterRunPose';
import {
  createLocomotionDynamicsState,
  resetLocomotionDynamicsState,
  stepLocomotionDynamics,
  type LocomotionDynamicsState,
} from '../game/locomotionDynamics';
import {
  createPaceHoldTransitionState,
  stepPaceHoldTransition,
} from '../game/locomotionTransition';
import {
  clampPlayerFromZTargetNpc,
  createZTargetCameraState,
  resetZTargetCameraState,
  resolveZTargetUnoccludedCameraPos,
  smoothstep01,
  stepZTargetCinematicTracker,
} from '../game/zTargetCamera';
import {
  MAX_CONVERSATION_TURNS,
  PLAYER_DISPLAY_NAME,
  buildTypewriterCache,
  computeDialogueBubbleReveal,
  createPlayerSpeechState,
  resetPlayerSpeechState,
  resolveNpcDisplayName,
  resolveNpcPersonality,
  resolvePlayerBubbleScreenPos,
  stepPlayerSpeechState,
  triggerContextualZTargetDialogue,
  triggerZTargetDialogueChoice,
  type TypewriterCache,
  type ZTargetDialogueChoice,
} from '../game/zTargetDialogue';
import { computeNpcTalkPoseInPlace, createNpcTalkPose } from '../game/npcTalkPose';
import {
  createNpcHeadLookState,
  resolveSocialWalkGlanceProfile,
  selectAmbientNpcLookTarget,
  stepNpcHeadLook,
  type AmbientNpcCandidate,
  type NpcHeadLookState,
} from '../game/npcHeadLook';
import {
  createProceduralFootIKState,
  resetProceduralFootIKState,
  stepProceduralFootIK,
  type ProceduralFootIKState,
} from '../game/proceduralFootIK';
import { resolvePedWalkSpeed } from '../game/types';
import { computeVehiclePulloutSeatOffsetZ } from '../game/characterArrestPose';
import { resolveArrestQtePrompt, type ArrestQteIconId, type KbmInputKind } from '../game/arrestQtePrompt';
import {
  applyCharacterAimPose,
  applyCharacterEuphoriaPose,
  applyCharacterExitPose,
  applyCharacterHijackPose,
  applyCharacterKnockdownPose,
  applyCharacterMolotovPose,
  applyCharacterPoliceArrestPose,
  applyCharacterPoliceDoorPose,
  applyCharacterRagdollPose,
  applyCharacterRunPose,
  applyCharacterSeatedPose,
  applyCharacterSwimPose,
  applyEjectedDriverPose,
  applyVehicleArrestContactIK,
  createCharacterGroup,
  resetCharacterStandingPose,
  setCharacterLodAndShadow,
  setVehicleLodAndShadow,
  updateVehicleDamageVisuals,
  updateVehicleWindowVisuals,
  type CharacterRig,
  type VehicleRig,
} from '../game3d/models3d';
import { computeCharacterAimAnglesFromLocalTargetInPlace } from '../game/aiming';
import {
  computeZTargetLookPoint,
  createAutoAimState,
  stepAutoAim,
} from '../game/autoAim';
import {
  CharacterRigPool,
  VehicleRigPool,
  disposeActiveCharacterRig,
  disposeActiveVehicleRig,
} from '../game3d/rigPool';
import { detectTextureCompressionCaps } from '../game3d/textureCompression';
import {
  computeEffectiveBudgets,
  getDefaultGraphicsSettings,
  loadGraphicsSettings,
  saveGraphicsSettings,
  type EffectiveRenderBudgets,
  type GraphicsSettings,
  type PerformanceTelemetry,
} from '../game/graphicsSettings';
import {
  formatPcBindingLabel,
  getDefaultAudioSettings,
  getDefaultDisplaySettings,
  getDefaultGamepadControls,
  getDefaultPcControls,
  loadAudioSettings,
  loadDisplaySettings,
  loadGamepadControls,
  loadPcControls,
  saveAudioSettings,
  saveDisplaySettings,
  saveGamepadControls,
  savePcControls,
  type AudioSettings,
  type DisplaySettings,
  type GamepadControlsSettings,
  type PcActionId,
  type PcControlsSettings,
} from '../game/settings';
import { syncWorldPopulationBubble } from '../game/populationStreaming';
import { createBulletDecalPool3D, type BulletDecalPool3D } from '../game3d/bulletDecals3d';
import { DynamicLightPool3D } from '../game3d/dynamicLights3d';
import { FireFx3D } from '../game3d/fireFx3d';
import { ParticlePool3D } from '../game3d/particles3d';
import { createPostProcessPipeline } from '../game3d/postProcess3d';
import { PuddleField3D } from '../game3d/puddles3d';
import { createWeather3DRig, type Weather3DRig } from '../game3d/weather3d';
import { createCaldasWorldProps3D, type WorldProps3D } from '../game3d/worldProps3d';
import {
  computePuddleSplashParams,
  getInitialWetnessForWeather,
  stepPuddleWetness,
} from '../game/puddles';
import { GameHud } from './GameHud';
import { GraphicsSettingsModal, type OptionsTabId } from './GraphicsSettingsModal';
import { ModalErrorBoundary } from './ModalErrorBoundary';
import { StatusModal } from './StatusModal';
import { WeaponWheel } from './WeaponWheel';
import type { CaldasrottenMinimapLiveState } from './CaldasrottenMinimap';
import { RadioWheel } from './RadioWheel';
import type { DeveloperMenuStateSnapshot } from './DeveloperMenuModal';
import { GameRecorder720p, formatRecordingDuration } from '../game/gameRecorder';
import {
  ABURRA_CALDAS_SPAWN,
  getAburraRegionTeleports,
  type MapId,
} from '../world/aburraConfig';
import { buildVallePlaces } from '../world/valleMap';
import type { ValleStreamingTelemetrySnapshot } from '../game3d/aburraWorldAdapter';

const MapPickerModal = lazy(() =>
  import('./MapPickerModal').then((m) => ({ default: m.MapPickerModal }))
);
const DeveloperMenuModal = lazy(() =>
  import('./DeveloperMenuModal').then((m) => ({ default: m.DeveloperMenuModal }))
);
import {
  exitNoclipSafely,
  isDevMenuToggleKey,
  spawnDevPedestriansInFront,
  spawnDevVehicleInFront,
  stepNoclipMovement,
  type DevPedRoleOption,
  type DevTeleportSpot,
} from '../game/devTools';
import {
  clampWheelVectorRadial,
  createRadioHoldState,
  getStationWheelAngleRad,
  RADIO_HOLD_THRESHOLD_SEC,
  RADIO_OFF_STATION_ID,
  selectStationFromWheelVector,
  stepRadioHold,
  stepRadioWheelStationByOffset,
  stepWheelPointerDelta,
  type RadioWheelUiState,
} from '../game/radio';
import { RadioPlayer } from '../game/radioPlayer';

const CAMERA_SEQUENCE: CameraPreset[] = ['chase', 'far', 'hood'];

const CAMERA_LABELS: Record<CameraPreset, string> = {
  chase: 'Tercera persona',
  far: 'Cámara amplia',
  hood: 'Capó / Cerca',
};

export interface CaldasWorldProps {
  selectedMapId?: MapId;
  onOpenStandaloneLab?: () => void;
  onLoadProgress?: (progress: number, label: string) => void;
  onEngineReady?: () => void;
  onEngineError?: (message: string) => void;
  onReturnToTitle: () => void;
}

export const CaldasWorld: React.FC<CaldasWorldProps> = ({
  selectedMapId = 'caldas',
  onOpenStandaloneLab,
  onLoadProgress,
  onEngineReady,
  onEngineError,
  onReturnToTitle,
}) => {
  const onLoadProgressRef = useRef(onLoadProgress);
  onLoadProgressRef.current = onLoadProgress;
  const onEngineReadyRef = useRef(onEngineReady);
  onEngineReadyRef.current = onEngineReady;
  const onEngineErrorRef = useRef(onEngineError);
  onEngineErrorRef.current = onEngineError;
  const onReturnToTitleRef = useRef(onReturnToTitle);
  onReturnToTitleRef.current = onReturnToTitle;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<GameEngine | null>(null);

  const speechBubbleRefs = useRef<Array<HTMLDivElement | null>>([null, null, null, null]);
  const speechBoxRefs = useRef<Array<HTMLDivElement | null>>([null, null, null, null]);
  const speechTailRefs = useRef<Array<HTMLDivElement | null>>([null, null, null, null]);
  const speechSizerRefs = useRef<Array<HTMLSpanElement | null>>([null, null, null, null]);
  const speechMsgWrapRefs = useRef<Array<HTMLSpanElement | null>>([null, null, null, null]);
  const speechTextRefs = useRef<Array<HTMLSpanElement | null>>([null, null, null, null]);
  const speechCaretRefs = useRef<Array<HTMLSpanElement | null>>([null, null, null, null]);
  const speechRoleRefs = useRef<Array<HTMLSpanElement | null>>([null, null, null, null]);
  const zTargetActiveRef = useRef<boolean>(false);
  const zTargetLockedPedIdRef = useRef<string | null>(null);
  const zTargetDofElRef = useRef<HTMLDivElement | null>(null);
  const zTargetDofMaskKeyRef = useRef<string>('');
  const zTargetDofActiveRef = useRef<boolean>(false);
  const zTargetDofHideTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (zTargetDofHideTimerRef.current !== null) {
        window.clearTimeout(zTargetDofHideTimerRef.current);
        zTargetDofHideTimerRef.current = null;
      }
    };
  }, []);
  const playerBubbleElRef = useRef<HTMLDivElement | null>(null);
  const playerBubbleBoxRef = useRef<HTMLDivElement | null>(null);
  const playerBubbleTagRef = useRef<HTMLSpanElement | null>(null);
  const playerBubbleSizerRef = useRef<HTMLSpanElement | null>(null);
  const playerBubbleTextRef = useRef<HTMLSpanElement | null>(null);
  const playerBubbleCaretRef = useRef<HTMLSpanElement | null>(null);
  const playerBubbleTailRef = useRef<HTMLDivElement | null>(null);
  const playerTypewriterCacheRef = useRef<TypewriterCache | null>(null);
  const playerLastUtteranceIdRef = useRef<number>(-1);
  const npcTypewriterCachesRef = useRef<Array<TypewriterCache | null>>([null, null, null, null]);
  const npcLastBubbleKeysRef = useRef<Array<string>>(['', '', '', '']);

  const hudPhase = useHudSelector((s) => s.phase);
  const hudInVehicle = useHudSelector((s) => s.inVehicle);
  const hudGamepadConnected = useHudSelector((s) => Boolean(s.gamepadConnected));
  const hudGamepadProfile = useHudSelector((s) => s.gamepadProfile);
  const hudGamepadLabel = useHudSelector((s) => s.gamepadLabel);
  const [mapModalOpen, setMapModalOpen] = useState(false);
  const [mapModalMode, setMapModalMode] = useState<'gps' | 'teleport'>('gps');
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [devMenuOpen, setDevMenuOpen] = useState(false);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [devMenuState, setDevMenuState] = useState<DeveloperMenuStateSnapshot>({
    weather: 'clear',
    weatherCurrent: 'clear',
    weatherBlend: 1,
    weatherTransitioning: false,
    weatherTransitionRemainingSec: 0,
    weatherTransitionMode: 'accelerated',
    puddleWetness: 0,
    solarHours: 9.5,
    headlightsOn: true,
    noclip: false,
    noclipSpeed: 1,
    godMode: false,
    wantedLevel: 0,
    inVehicle: false,
    vehicleName: null,
    posX: 0,
    posZ: 0,
    posY: 0,
  });
  const [isFullscreen, setIsFullscreen] = useState<boolean>(
    () => typeof document !== 'undefined' && Boolean(document.fullscreenElement)
  );
  const [graphicsSettings, setGraphicsSettings] = useState<GraphicsSettings>(() =>
    loadGraphicsSettings(false)
  );
  const [displaySettings, setDisplaySettings] = useState<DisplaySettings>(() =>
    loadDisplaySettings()
  );
  const [audioSettings, setAudioSettings] = useState<AudioSettings>(() =>
    loadAudioSettings()
  );
  const [pcControls, setPcControls] = useState<PcControlsSettings>(() =>
    loadPcControls()
  );
  const [gamepadControls, setGamepadControls] = useState<GamepadControlsSettings>(() =>
    loadGamepadControls()
  );
  const [perfTelemetry, setPerfTelemetry] = useState<PerformanceTelemetry>({
    fps: 60,
    drawCalls: 0,
    triangles: 0,
    visibleChunks: 0,
    totalChunks: 0,
    activeVehicles: 0,
    activePeds: 0,
    renderWidth: typeof window !== 'undefined' ? window.innerWidth : 1280,
    renderHeight: typeof window !== 'undefined' ? window.innerHeight : 720,
  });
  const [placesUi] = useState<CaldasPlace[]>(() =>
    selectedMapId === 'aburra' ? buildVallePlaces() : [...getActiveMap().places]
  );
  const [customWaypointUi, setCustomWaypointUi] = useState<CustomWaypoint | null>(null);
  const [streamingOverlayOpen, setStreamingOverlayOpen] = useState(false);
  const [showJunctions, setShowJunctions] = useState(false);
  const [showNursery, setShowNursery] = useState(false);
  const [showTreeLodColors, setShowTreeLodColors] = useState(false);
  const [showRoadInspector, setShowRoadInspector] = useState(false);
  const [roadInspectorHit, setRoadInspectorHit] = useState<RoadInspectorHit | null>(null);
  const [showInvariantColors, setShowInvariantColors] = useState(false);
  const [useDtm, setUseDtm] = useState(true);
  const [roadMode, setRoadMode] = useState<'clasico' | 'skylines' | 'hibrido'>('clasico');
  const [experimentalRoads, setExperimentalRoads] = useState(false);
  const experimentalRoadsRef = useRef(false);
  experimentalRoadsRef.current = experimentalRoads;
  const [labModeOpen, setLabModeOpen] = useState(false);
  const [labUiSnapshot, setLabUiSnapshot] = useState<LabUiSnapshot | null>(null);
  const labControllerRef = useRef<LabModeController | null>(null);
  const [invariantSummary, setInvariantSummary] = useState<{
    tileKey: string | null;
    counts: Partial<Record<InvariantId, number>>;
  }>({ tileKey: null, counts: {} });
  const [streamingTelemetry, setStreamingTelemetry] =
    useState<ValleStreamingTelemetrySnapshot | null>(null);
  const regionTeleportsUi = getAburraRegionTeleports();

  const mapModalOpenRef = useRef(false);
  mapModalOpenRef.current = mapModalOpen;
  const settingsModalOpenRef = useRef(false);
  settingsModalOpenRef.current = settingsModalOpen;
  const devMenuOpenRef = useRef(false);
  devMenuOpenRef.current = devMenuOpen;
  const labModeOpenRef = useRef(false);
  labModeOpenRef.current = labModeOpen;
  const onOpenStandaloneLabRef = useRef(onOpenStandaloneLab);
  onOpenStandaloneLabRef.current = onOpenStandaloneLab;
  const devComboBoxRef = useRef<HTMLDivElement | null>(null);
  const devComboBarRef = useRef<HTMLDivElement | null>(null);
  const devComboLabelRef = useRef<HTMLSpanElement | null>(null);
  const settingsCapturingRef = useRef(false);
  const noclipRef = useRef(false);
  const noclipSpeedRef = useRef(1);
  const godModeRef = useRef(false);
  const devSpawnIdRef = useRef(1);
  const weatherTransitionModeRef = useRef<WeatherTransitionMode>('accelerated');
  const weatherRigRef = useRef<Weather3DRig | null>(null);
  const dynamicLightPool3dRef = useRef<DynamicLightPool3D | null>(null);
  const fireFx3dRef = useRef<FireFx3D | null>(null);
  const molotovProjectilesRef = useRef<MolotovProjectile[]>([]);
  const molotovZonesRef = useRef<MolotovFireZone[]>([]);
  const molotovArcScratchRef = useRef<MolotovArcPreview>(createMolotovArcPreviewScratch());
  const molotovAimPreviewActiveRef = useRef<boolean>(false);
  const hijackSeqRef = useRef<HijackSequenceState | null>(null);
  const vehicleApproachRef = useRef<VehicleApproachState | null>(null);
  const exitSeqRef = useRef<VehicleExitSequenceState | null>(null);
  const policeArrestSeqRef = useRef<PoliceArrestSequenceState | null>(null);
  const arrestQteElRef = useRef<HTMLDivElement | null>(null);
  const arrestQteRingRef = useRef<SVGCircleElement | null>(null);
  const arrestQteTimeRingRef = useRef<SVGCircleElement | null>(null);
  const arrestQteKeyRef = useRef<HTMLSpanElement | null>(null);
  const arrestQteLabelRef = useRef<HTMLSpanElement | null>(null);
  const arrestQteTimeRef = useRef<HTMLSpanElement | null>(null);
  const arrestQteIconRefs = useRef<Record<ArrestQteIconId, HTMLSpanElement | null>>({
    ps_square: null,
    xbox_x: null,
    switch_y: null,
    generic_x: null,
    mouse_left: null,
    keyboard_x: null,
  });
  const arrestQteLastIconRef = useRef<ArrestQteIconId | null>(null);
  const arrestQteBounceRef = useRef<number>(0);
  const lastKbmKindRef = useRef<KbmInputKind>('mouse');
  const graphicsSettingsRef = useRef<GraphicsSettings>(graphicsSettings);
  graphicsSettingsRef.current = graphicsSettings;
  const displaySettingsRef = useRef<DisplaySettings>(displaySettings);
  displaySettingsRef.current = displaySettings;
  const audioSettingsRef = useRef<AudioSettings>(audioSettings);
  audioSettingsRef.current = audioSettings;
  const pcControlsRef = useRef<PcControlsSettings>(pcControls);
  pcControlsRef.current = pcControls;
  const gamepadControlsRef = useRef<GamepadControlsSettings>(gamepadControls);
  gamepadControlsRef.current = gamepadControls;
  const budgetsRef = useRef<EffectiveRenderBudgets>(computeEffectiveBudgets(graphicsSettings));
  budgetsRef.current = computeEffectiveBudgets(graphicsSettings);
  const isSoftwareGlRef = useRef<boolean>(false);
  const perfTelemetryRef = useRef<PerformanceTelemetry>(perfTelemetry);
  const streamIdCounterRef = useRef({ vehicle: 1, ped: 1 });
  const lastStreamRef = useRef({ x: 0, z: 0, timer: 0, densityKey: '' });

  const phaseRef = useRef<GamePhase>('playing');
  const cameraPresetRef = useRef<CameraPreset>('chase');
  const chaseCamStateRef = useRef<ChaseCameraState>(createChaseCameraState(-Math.PI / 2));
  const userOrbitOffsetRef = useRef<number>(0);
  const cameraPitchRef = useRef<number>(0.2);
  const cameraZoomOffsetRef = useRef<number>(0);
  const orbitIdleTimeRef = useRef<number>(2.0);
  const lookBehindRef = useRef<boolean>(false);
  const headlightsManualRef = useRef<boolean>(true);
  const steerInputRef = useRef<number>(0);
  const throttleInputRef = useRef<number>(0);
  const draggingLookRef = useRef<{ active: boolean; lastX: number; lastY: number; movedDist: number }>({
    active: false,
    lastX: 0,
    lastY: 0,
    movedDist: 0,
  });
  const mouseAimMovedRef = useRef<number>(0);

  const [initialWorldEntities] = useState(() => {
    const p = createInitialPlayer();
    if (selectedMapId === 'aburra') {
      p.lat = ABURRA_CALDAS_SPAWN.lat;
      p.lng = ABURRA_CALDAS_SPAWN.lng;
      p.heading = ABURRA_CALDAS_SPAWN.headingRad;
      p.verticalY = 0.1;
      return {
        player: p,
        vehicles: [] as Vehicle[],
        pedestrians: [] as Pedestrian[],
        trafficSignalPoles: [] as TrafficSignalPole[],
      };
    }
    return {
      player: p,
      vehicles: createInitialVehicles(),
      pedestrians: createInitialPedestrians(),
      trafficSignalPoles: createInitialTrafficSignalPoles(),
    };
  });
  const playerRef = useRef<PlayerState>(initialWorldEntities.player);
  const vehiclesRef = useRef<Vehicle[]>(initialWorldEntities.vehicles);
  const pedestriansRef = useRef<Pedestrian[]>(initialWorldEntities.pedestrians);
  const trafficSignalPolesRef = useRef<TrafficSignalPole[]>(
    initialWorldEntities.trafficSignalPoles
  );
  const customWaypointRef = useRef<CustomWaypoint | null>(null);
  const placesRef = useRef<CaldasPlace[]>([...getActiveMap().places]);
  const minimapLiveRef = useRef<CaldasrottenMinimapLiveState>({
    player: playerRef.current,
    vehicles: vehiclesRef.current,
    customWaypoint: customWaypointRef.current,
    cameraYaw: chaseCamStateRef.current.yaw,
    timeSec: 0,
  });
  const weatherRef = useRef<WeatherState>(createInitialWeather());
  const audioRef = useRef<GameAudio>(new GameAudio());
  const gameRecorderRef = useRef<GameRecorder720p>(new GameRecorder720p());
  const [isRecording, setIsRecording] = useState(false);
  const [recordingElapsedSec, setRecordingElapsedSec] = useState(0);
  const [radioPlayerInstance] = useState<RadioPlayer>(() => new RadioPlayer());
  const radioPlayerRef = useRef<RadioPlayer>(radioPlayerInstance);

  const worldPropsRef = useRef<WorldProps3D | null>(null);
  const maxAnisotropyRef = useRef<number>(4);
  const particles3dRef = useRef<ParticlePool3D | null>(null);
  const puddleField3dRef = useRef<PuddleField3D | null>(null);
  const puddleWetnessRef = useRef<number>(0);
  const lastRainAmountRef = useRef<number>(0);
  const footSplashCooldownRef = useRef<number>(0);
  const puddleAudioCooldownRef = useRef<number>(0);
  const wheelSplashCooldownsRef = useRef<number[]>([0, 0, 0, 0, 0, 0]);
  const npcSplashCooldownsRef = useRef<Map<string, number>>(new Map());
  const bulletDecals3dRef = useRef<BulletDecalPool3D | null>(null);
  const wheelLastPointerRef = useRef<{ active: boolean; x: number; y: number }>({
    active: false,
    x: 0,
    y: 0,
  });
  const radioWheelSyncedRef = useRef<{
    selectedStationId: string;
    dxQ: number;
    dyQ: number;
    sig: string;
  }>({
    selectedStationId: '',
    dxQ: 0,
    dyQ: 0,
    sig: '',
  });

  const topThrowableRef = useRef<ThrowableKind>('molotov');
  const [weaponWheelUi, setWeaponWheelUi] = useState<{
    open: boolean;
    selected: WeaponId;
    topSlotWeapon: ThrowableKind;
    dx: number;
    dy: number;
    ammo: number;
    magSize: number;
    molotovAmmo: number;
    molotovMaxAmmo: number;
    grenadeAmmo: number;
    grenadeMaxAmmo: number;
  }>({
    open: false,
    selected: 'unarmed',
    topSlotWeapon: 'molotov',
    dx: 0,
    dy: 0,
    ammo: PISTOL_MAG_SIZE,
    magSize: PISTOL_MAG_SIZE,
    molotovAmmo: MOLOTOV_INITIAL_AMMO,
    molotovMaxAmmo: MOLOTOV_MAX_AMMO,
    grenadeAmmo: GRENADE_INITIAL_AMMO,
    grenadeMaxAmmo: GRENADE_MAX_AMMO,
  });
  const weaponWheelRef = useRef<{
    open: boolean;
    selected: WeaponId;
    topSlotWeapon: ThrowableKind;
    dx: number;
    dy: number;
    lastSyncMs: number;
  }>({
    open: false,
    selected: 'unarmed',
    topSlotWeapon: 'molotov',
    dx: 0,
    dy: 0,
    lastSyncMs: 0,
  });
  const [radioWheelUi, setRadioWheelUi] = useState<RadioWheelUiState>({
    open: false,
    selectedStationId: 'emisora1',
    activeStationId: 'emisora1',
    dx: 0,
    dy: -44,
    stations: [],
  });
  const radioWheelRef = useRef<{
    open: boolean;
    selectedStationId: string;
    activeStationId: string;
    dx: number;
    dy: number;
    openedAtMs: number;
    stickMoved: boolean;
    lastSyncMs: number;
  }>({
    open: false,
    selectedStationId: 'emisora1',
    activeStationId: 'emisora1',
    dx: 0,
    dy: -44,
    openedAtMs: 0,
    stickMoved: false,
    lastSyncMs: 0,
  });
  const mouseButtonsHeldRef = useRef<Record<number, boolean>>({});
  const mouseButtonJustPressedRef = useRef<Record<number, boolean>>({});
  const reloadRequestedRef = useRef<boolean>(false);
  const quickWeaponBadgeRef = useRef<{ weapon: WeaponId; timer: number } | null>(null);
  const weaponVisualStateRef = useRef<{
    isAiming: boolean;
    activelyAiming: boolean;
    aimPitch: number;
    recoil01: number;
    muzzleFlashActive: boolean;
    molotovThrow01: number;
  }>({
    isAiming: false,
    activelyAiming: false,
    aimPitch: 0,
    recoil01: 0,
    muzzleFlashActive: false,
    molotovThrow01: 0,
  });

  const traumaRef = useRef<number>(0);
  const explosionCamRef = useRef<ExplosionCameraFeedbackState>(createExplosionCameraFeedback());
  const elapsedSecRef = useRef<number>(0);
  const stolenCountRef = useRef<number>(0);
  const endReasonRef = useRef<'wasted' | 'busted' | null>(null);
  const toastRef = useRef<{ text: string; timer: number } | null>(null);
  const vehicleBannerRef = useRef<{ info: VehicleBannerInfo; timer: number } | null>(null);
  const zoneBannerRef = useRef<{ info: ZoneBannerInfo; timer: number } | null>(null);
  const lastSectorRef = useRef<string>(
    getSectorName(getActiveMap().origin.lat, getActiveMap().origin.lng)
  );
  const nextPoliceSpawnIdRef = useRef<number>(1);

  const keysHeldRef = useRef<Record<string, boolean>>({});
  const justPressedRef = useRef<{
    interact: boolean;
    honk: boolean;
    jump: boolean;
    dialogueGood: boolean;
    dialogueBad: boolean;
  }>({
    interact: false,
    honk: false,
    jump: false,
    dialogueGood: false,
    dialogueBad: false,
  });

  const gamepadIndexRef = useRef<number | null>(null);
  const gamepadEdgeTrackerRef = useRef(createGamepadEdgeTracker());
  const gamepadMenuRepeaterRef = useRef(createGamepadMenuRepeater());
  const gamepadStatusRef = useRef<{
    connected: boolean;
    profile: GamepadProfile;
    label: string;
  }>({ connected: false, profile: 'generic', label: '' });
  const prevDriveSurfaceRef = useRef<DrivingSurface | null>(null);
  const driveDistTraveledRef = useRef<number>(0);
  const lastSurfaceRumbleMsRef = useRef<number>(0);
  const crashRumbleUntilMsRef = useRef<number>(0);
  const activeInputDeviceRef = useRef<'kbm' | 'gamepad'>('kbm');
  const lastRumbleDeviceRef = useRef<'kbm' | 'gamepad'>('kbm');
  const forceHudSyncRef = useRef<boolean>(false);

  const showToast = useCallback((text: string, duration = 2.6) => {
    toastRef.current = { text, timer: duration };
    forceHudSyncRef.current = true;
  }, []);

  const syncBodyState = useCallback((nextPhase: GamePhase) => {
    document.body.dataset.state = nextPhase;
  }, []);

  const resetWorld = useCallback(
    (targetPhase: GamePhase) => {
      const nextPlayer = createInitialPlayer();
      if (selectedMapId === 'aburra') {
        nextPlayer.lat = ABURRA_CALDAS_SPAWN.lat;
        nextPlayer.lng = ABURRA_CALDAS_SPAWN.lng;
        nextPlayer.heading = ABURRA_CALDAS_SPAWN.headingRad;
        nextPlayer.verticalY = 0.1;
        playerRef.current = nextPlayer;
        vehiclesRef.current = [];
        pedestriansRef.current = [];
        trafficSignalPolesRef.current = [];
      } else {
        playerRef.current = nextPlayer;
        vehiclesRef.current = createInitialVehicles();
        pedestriansRef.current = createInitialPedestrians();
        trafficSignalPolesRef.current = createInitialTrafficSignalPoles();
      }
      worldPropsRef.current?.syncTrafficSignalPoles(trafficSignalPolesRef.current);
      customWaypointRef.current = null;
      minimapLiveRef.current.player = playerRef.current;
      minimapLiveRef.current.vehicles = vehiclesRef.current;
      minimapLiveRef.current.customWaypoint = null;
      setCustomWaypointUi(null);
      weatherRef.current = createInitialWeather();
      puddleWetnessRef.current = 0;
      lastRainAmountRef.current = 0;
      footSplashCooldownRef.current = 0;
      wheelSplashCooldownsRef.current.fill(0);
      npcSplashCooldownsRef.current.clear();
      particles3dRef.current?.reset();
      bulletDecals3dRef.current?.reset();
      dynamicLightPool3dRef.current?.reset();
      fireFx3dRef.current?.reset();
      molotovProjectilesRef.current = [];
      molotovZonesRef.current = [];
      molotovAimPreviewActiveRef.current = false;
      wheelLastPointerRef.current.active = false;
      topThrowableRef.current = 'molotov';
      weaponWheelRef.current = {
        open: false,
        selected: 'unarmed',
        topSlotWeapon: 'molotov',
        dx: 0,
        dy: 0,
        lastSyncMs: 0,
      };
      setWeaponWheelUi({
        open: false,
        selected: 'unarmed',
        topSlotWeapon: 'molotov',
        dx: 0,
        dy: 0,
        ammo: PISTOL_MAG_SIZE,
        magSize: PISTOL_MAG_SIZE,
        molotovAmmo: MOLOTOV_INITIAL_AMMO,
        molotovMaxAmmo: MOLOTOV_MAX_AMMO,
        grenadeAmmo: GRENADE_INITIAL_AMMO,
        grenadeMaxAmmo: GRENADE_MAX_AMMO,
      });
      radioWheelRef.current = {
        open: false,
        selectedStationId: radioPlayerRef.current.getCurrentStationId(),
        activeStationId: radioPlayerRef.current.getCurrentStationId(),
        dx: 0,
        dy: -44,
        openedAtMs: 0,
        stickMoved: false,
        lastSyncMs: 0,
      };
      setRadioWheelUi((prev) => ({ ...prev, open: false }));
      mouseButtonsHeldRef.current = {};
      mouseButtonJustPressedRef.current = {};
      reloadRequestedRef.current = false;
      quickWeaponBadgeRef.current = null;
      weaponVisualStateRef.current = {
        isAiming: false,
        activelyAiming: false,
        aimPitch: 0,
        recoil01: 0,
        muzzleFlashActive: false,
        molotovThrow01: 0,
      };
      chaseCamStateRef.current = createChaseCameraState(playerRef.current.heading);
      userOrbitOffsetRef.current = 0;
      cameraPitchRef.current = 0.2;
      cameraZoomOffsetRef.current = 0;
      orbitIdleTimeRef.current = 2.0;
      lookBehindRef.current = false;
      steerInputRef.current = 0;
      traumaRef.current = 0;
      explosionCamRef.current = createExplosionCameraFeedback();
      hijackSeqRef.current = null;
      vehicleApproachRef.current = null;
      exitSeqRef.current = null;
      policeArrestSeqRef.current = null;
      elapsedSecRef.current = 0;
      stolenCountRef.current = 0;
      endReasonRef.current = null;
      toastRef.current = null;
      vehicleBannerRef.current = null;
      zoneBannerRef.current = null;
      lastSectorRef.current = getSectorName(playerRef.current.lat, playerRef.current.lng);
      keysHeldRef.current = {};
      justPressedRef.current = {
        interact: false,
        honk: false,
        jump: false,
        dialogueGood: false,
        dialogueBad: false,
      };
      zTargetActiveRef.current = false;
      zTargetLockedPedIdRef.current = null;
      engineRef.current?.resetSpeechState();
      phaseRef.current = targetPhase;
      audioRef.current.silenceLoops();
      if (targetPhase === 'playing') {
        radioPlayerRef.current.startNewSession();
      }
      radioPlayerRef.current.setPlaybackActive(false);
      if (targetPhase !== 'playing') {
        document.exitPointerLock?.();
      }
      syncBodyState(targetPhase);
      hudStore.set((prev) => ({
        ...prev,
        phase: targetPhase,
        hp: PLAYER_MAX_HP,
        maxHp: PLAYER_MAX_HP,
        cash: 250,
        wantedLevel: 0,
        wantedState: 'none',
        wantedDispatching: false,
        wantedEscaping: false,
        wantedEvadeProgress: 0,
        wantedCooldownLeft: 0,
        bustedProgress: 0,
        inVehicle: false,
        speedKmh: 0,
        vehicleOnFire: false,
        vehicleFireTimeLeft: 0,
        customWaypoint: null,
        vehicleBanner: null,
        zoneBanner: null,
        endReason: null,
        equippedWeapon: 'unarmed',
        pistolAmmo: PISTOL_MAG_SIZE,
        pistolMagSize: PISTOL_MAG_SIZE,
        molotovAmmo: MOLOTOV_INITIAL_AMMO,
        molotovMaxAmmo: MOLOTOV_MAX_AMMO,
        grenadeAmmo: GRENADE_INITIAL_AMMO,
        grenadeMaxAmmo: GRENADE_MAX_AMMO,
        isReloading: false,
        isAiming: false,
        crosshairSpread: 0,
        hitMarkerActive: false,
        hitMarkerKill: false,
        quickWeaponBadge: null,
        radio: radioPlayerRef.current.getHudState(),
      }));
      setMapModalOpen(false);
      setDevMenuOpen(false);
      noclipRef.current = false;
      godModeRef.current = false;
    },
    [selectedMapId, syncBodyState]
  );

  const startGame = useCallback(
    (fromGesture = true) => {
      if (fromGesture) {
        audioRef.current.unlock();
      }
      if (phaseRef.current === 'gameover') {
        resetWorld('playing');
      } else {
        chaseCamStateRef.current = createChaseCameraState(playerRef.current.heading);
        userOrbitOffsetRef.current = 0;
        keysHeldRef.current = {};
        phaseRef.current = 'playing';
        syncBodyState('playing');
        radioPlayerRef.current.startNewSession();
        void radioPlayerRef.current.loadCatalog().then(() => {
          hudStore.set((prev) => ({ ...prev, radio: radioPlayerRef.current.getHudState() }));
        });
        const inVehNow = Boolean(playerRef.current.vehicleId);
        radioPlayerRef.current.setPlaybackActive(inVehNow);
        if (fromGesture && inVehNow) {
          radioPlayerRef.current.unlockFromGesture();
        }
        hudStore.set((prev) => ({
          ...prev,
          phase: 'playing',
          radio: radioPlayerRef.current.getHudState(),
        }));
        showToast('Bienvenido a Caldas 3D · Usa [G] para abrir el mapa GPS', 3.4);
      }
    },
    [resetWorld, showToast, syncBodyState]
  );

  const togglePause = useCallback(() => {
    if (phaseRef.current === 'playing') {
      phaseRef.current = 'paused';
      document.exitPointerLock?.();
      syncBodyState('paused');
      hudStore.set((prev) => ({ ...prev, phase: 'paused' }));
      audioRef.current.silenceLoops();
      keysHeldRef.current = {};
      lookBehindRef.current = false;
      steerInputRef.current = 0;
      setMapModalOpen(false);
      if (radioWheelRef.current.open) {
        radioWheelRef.current.open = false;
        setRadioWheelUi((prev) => ({ ...prev, open: false }));
      }
      engineRef.current?.getValleAdapter()?.notifyPausedState(true);
    } else if (phaseRef.current === 'paused') {
      phaseRef.current = 'playing';
      syncBodyState('playing');
      hudStore.set((prev) => ({ ...prev, phase: 'playing' }));
      keysHeldRef.current = {};
      lookBehindRef.current = false;
      steerInputRef.current = 0;
      engineRef.current?.getValleAdapter()?.notifyPausedState(false);
    }
  }, [syncBodyState]);

  const handleCycleWeather = useCallback(() => {
    const curH = weatherRigRef.current?.getSolarTimeHours() ?? 12.0;
    weatherRef.current = cycleWeather(weatherRef.current, 'accelerated', curH);
    showToast(`Clima → ${WEATHER_LABELS[weatherRef.current.next]}`, 2.4);
  }, [showToast]);

  const handleCycleCamera = useCallback(() => {
    const idx = CAMERA_SEQUENCE.indexOf(cameraPresetRef.current);
    const next = CAMERA_SEQUENCE[(idx + 1) % CAMERA_SEQUENCE.length];
    cameraPresetRef.current = next;
    showToast(`Cámara: ${CAMERA_LABELS[next]}`, 1.8);
  }, [showToast]);

  useEffect(() => {
    const player = radioPlayerRef.current;
    audioRef.current.applySettings(audioSettingsRef.current);
    player.applyAudioSettings(audioSettingsRef.current);
    player.setStaticAudioHandler({
      start: (durationSec) => audioRef.current.playRadioStatic(durationSec),
      stop: () => audioRef.current.stopRadioStatic(),
    });
    const activeNow =
      phaseRef.current === 'playing' &&
      Boolean(playerRef.current.vehicleId) &&
      !mapModalOpenRef.current &&
      !settingsModalOpenRef.current;
    player.setPlaybackActive(activeNow);
    return () => {
      player.dispose();
    };
  }, []);

  useEffect(() => {
    const active =
      hudPhase === 'playing' &&
      hudInVehicle &&
      !mapModalOpen &&
      !settingsModalOpen;
    radioPlayerRef.current.setPlaybackActive(active);
  }, [hudPhase, hudInVehicle, mapModalOpen, settingsModalOpen]);

  const handleToggleMute = useCallback(() => {
    const muted = audioRef.current.toggleMute();
    setAudioSettings((prev) => {
      const next = { ...prev, muted };
      saveAudioSettings(next);
      radioPlayerRef.current.applyAudioSettings(next);
      return next;
    });
  }, []);

  const refreshDevMenuState = useCallback(() => {
    const p = playerRef.current;
    const activeVeh = p.vehicleId
      ? vehiclesRef.current.find((v) => v.id === p.vehicleId) ?? null
      : null;
    const px = lngToX(activeVeh ? activeVeh.lng : p.lng);
    const pz = latToZ(activeVeh ? activeVeh.lat : p.lat);
    const py = activeVeh
      ? activeVeh.bodyY ?? surfaceHeightAtXZ(px, pz)
      : surfaceHeightAtXZ(px, pz) + (p.verticalY ?? 0);
    const wp = getWeatherTransitionProgress(weatherRef.current);
    setDevMenuState({
      weather: weatherRef.current.next,
      weatherCurrent: wp.from,
      weatherBlend: wp.progress01,
      weatherTransitioning: wp.transitioning,
      weatherTransitionRemainingSec: wp.remainingSec,
      weatherTransitionMode: weatherTransitionModeRef.current,
      puddleWetness: puddleWetnessRef.current,
      solarHours: weatherRigRef.current?.getSolarTimeHours() ?? 9.5,
      headlightsOn: headlightsManualRef.current,
      noclip: noclipRef.current,
      noclipSpeed: noclipSpeedRef.current,
      godMode: godModeRef.current,
      wantedLevel: p.wantedLevel,
      inVehicle: Boolean(activeVeh),
      vehicleName: activeVeh ? activeVeh.name : null,
      posX: px,
      posZ: pz,
      posY: py,
    });
  }, []);

  useEffect(() => {
    if (!devMenuOpen) return;
    const id = window.setInterval(() => {
      refreshDevMenuState();
    }, 220);
    return () => window.clearInterval(id);
  }, [devMenuOpen, refreshDevMenuState]);

  const handleToggleDevMenu = useCallback(() => {
    if (devMenuOpenRef.current) {
      setDevMenuOpen(false);
      return;
    }
    if (phaseRef.current !== 'playing') return;
    document.exitPointerLock?.();
    keysHeldRef.current = {};
    mouseButtonsHeldRef.current = {};
    mouseButtonJustPressedRef.current = {};
    lookBehindRef.current = false;
    draggingLookRef.current.active = false;
    setMapModalOpen(false);
    setSettingsModalOpen(false);
    refreshDevMenuState();
    setDevMenuOpen(true);
  }, [refreshDevMenuState]);

  const handleDevSpawnVehicle = useCallback(
    (kind: Vehicle['kind'], autoBoard: boolean) => {
      const p = playerRef.current;
      const veh = spawnDevVehicleInFront(
        p,
        vehiclesRef.current,
        kind,
        devSpawnIdRef.current++,
        { autoBoard }
      );
      if (autoBoard) {
        vehicleApproachRef.current = null;
        hijackSeqRef.current = null;
        exitSeqRef.current = null;
        chaseCamStateRef.current.yaw = veh.heading;
        vehicleBannerRef.current = {
          info: {
            name: veh.name,
            kind: veh.kind,
            color: veh.color,
            accentColor: veh.accentColor,
            maxSpeedKmh: Math.round(veh.maxSpeed * 3.6),
          },
          timer: 3.0,
        };
      }
      refreshDevMenuState();
      showToast(`Dev: ${veh.name} spawneado`, 2.0);
    },
    [refreshDevMenuState, showToast]
  );

  const handleDevRepairVehicle = useCallback(() => {
    const p = playerRef.current;
    const v = p.vehicleId ? vehiclesRef.current.find((item) => item.id === p.vehicleId) : null;
    if (!v) return;
    v.hp = v.maxHp;
    resetVehiclePanelDamage(v);
    v.brokenWindows = undefined;
    v.onFire = false;
    v.fireTimer = 0;
    v.waterDamaged = false;
    v.waterSubmergeTime = 0;
    v.smokeTimer = 0;
    v.fallen = false;
    v.fallAngle = 0;
    v.fallAngularVel = 0;
    refreshDevMenuState();
    showToast(`Dev: ${v.name} reparado al 100%`, 1.8);
  }, [refreshDevMenuState, showToast]);

  const handleDevClearExtraVehicles = useCallback(() => {
    const p = playerRef.current;
    const list = vehiclesRef.current;
    if (p.vehicleId && p.vehicleId.startsWith('dev-veh-')) {
      p.vehicleId = null;
      vehicleBannerRef.current = null;
    }
    let removed = 0;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].id.startsWith('dev-veh-')) {
        list.splice(i, 1);
        removed++;
      }
    }
    refreshDevMenuState();
    showToast(`Dev: ${removed} vehículos eliminados`, 1.8);
  }, [refreshDevMenuState, showToast]);

  const handleDevSetWeatherTransitionMode = useCallback(
    (mode: WeatherTransitionMode) => {
      weatherTransitionModeRef.current = mode;
      if (mode !== 'immediate' && weatherRef.current.current !== weatherRef.current.next) {
        weatherRef.current = startWeatherTransition(
          weatherRef.current,
          weatherRef.current.next,
          mode
        );
      }
      refreshDevMenuState();
      const label =
        mode === 'immediate' ? 'Inmediata' : mode === 'accelerated' ? 'Acelerada' : 'Gradual';
      showToast(`Transición clima: ${label}`, 1.6);
    },
    [refreshDevMenuState, showToast]
  );

  const handleDevSetWeather = useCallback(
    (w: WeatherType, modeOverride?: WeatherTransitionMode) => {
      const curH = weatherRigRef.current?.getSolarTimeHours() ?? 11.0;
      if (!isWeatherAllowedAtHour(w, curH)) {
        const msg = isNightSolarHour(curH)
          ? 'Clima solo disponible de día'
          : 'Clima solo disponible de noche';
        showToast(msg, 1.8);
        return;
      }
      const mode = modeOverride ?? weatherTransitionModeRef.current;
      weatherRef.current = startWeatherTransition(weatherRef.current, w, mode);
      if (mode === 'immediate') {
        puddleWetnessRef.current = getInitialWetnessForWeather(w);
        lastRainAmountRef.current = computeSolarLightingState(curH, weatherRef.current).rainAmount;
        showToast(`Dev Clima (inmediato): ${WEATHER_LABELS[w]}`, 1.8);
      } else {
        const modeTag = mode === 'accelerated' ? 'acelerado' : 'gradual';
        showToast(`Dev Clima (${modeTag}): → ${WEATHER_LABELS[w]}`, 2.2);
      }
      refreshDevMenuState();
    },
    [refreshDevMenuState, showToast]
  );

  const handleDevSetSolarHours = useCallback(
    (hours: number) => {
      weatherRigRef.current?.setSolarTimeHours(hours);
      const isNight = isNightSolarHour(hours);
      const cur = weatherRef.current;
      const targetWeather = cur.next;
      if (!isWeatherAllowedAtHour(targetWeather, hours)) {
        const mapped = mapWeatherToTimeOfDay(targetWeather, isNight);
        weatherRef.current = startWeatherTransition(cur, mapped, 'immediate');
        puddleWetnessRef.current = getInitialWetnessForWeather(mapped);
        lastRainAmountRef.current = computeSolarLightingState(hours, weatherRef.current).rainAmount;
      } else if (!isWeatherAllowedAtHour(cur.current, hours)) {
        const mapped = mapWeatherToTimeOfDay(cur.current, isNight);
        weatherRef.current = {
          ...cur,
          current: mapped,
          next: mapped,
          blend: 1,
          transitionDurationSec: 0,
        };
      }
      refreshDevMenuState();
    },
    [refreshDevMenuState]
  );

  const handleDevToggleHeadlights = useCallback(() => {
    headlightsManualRef.current = !headlightsManualRef.current;
    refreshDevMenuState();
    showToast(headlightsManualRef.current ? 'Farolas: Encendidas' : 'Farolas: Apagadas', 1.6);
  }, [refreshDevMenuState, showToast]);

  const handleDevSpawnNpcs = useCallback(
    (role: DevPedRoleOption, count: number) => {
      spawnDevPedestriansInFront(
        playerRef.current,
        pedestriansRef.current,
        role,
        count,
        devSpawnIdRef.current
      );
      devSpawnIdRef.current += count;
      refreshDevMenuState();
      showToast(`Dev: +${count} NPC${count > 1 ? 's' : ''} spawneados`, 1.8);
    },
    [refreshDevMenuState, showToast]
  );

  const handleDevClearExtraNpcs = useCallback(() => {
    const list = pedestriansRef.current;
    let removed = 0;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].id.startsWith('dev-ped-')) {
        list.splice(i, 1);
        removed++;
      }
    }
    refreshDevMenuState();
    showToast(`Dev: ${removed} NPCs eliminados`, 1.8);
  }, [refreshDevMenuState, showToast]);

  const handleDevToggleNoclip = useCallback(() => {
    const next = !noclipRef.current;
    noclipRef.current = next;
    steerInputRef.current = 0;
    throttleInputRef.current = 0;
    if (!next) {
      const p = playerRef.current;
      const activeVeh = p.vehicleId
        ? vehiclesRef.current.find((v) => v.id === p.vehicleId) ?? null
        : null;
      exitNoclipSafely(p, activeVeh);
    }
    refreshDevMenuState();
    showToast(next ? 'Modo Noclip: ACTIVADO' : 'Modo Noclip: Desactivado', 1.8);
  }, [refreshDevMenuState, showToast]);

  const handleDevSetNoclipSpeed = useCallback(
    (mult: number) => {
      noclipSpeedRef.current = mult;
      refreshDevMenuState();
    },
    [refreshDevMenuState]
  );

  const handleDevToggleGodMode = useCallback(() => {
    const next = !godModeRef.current;
    godModeRef.current = next;
    if (next) {
      const p = playerRef.current;
      p.hp = p.maxHp;
      p.stamina = 100;
      p.bustedProgress = 0;
      p.bustedDone = false;
      p.arrestGlobalCooldown = 0;
      const activeVeh = p.vehicleId
        ? vehiclesRef.current.find((v) => v.id === p.vehicleId) ?? null
        : null;
      if (activeVeh) {
        activeVeh.hp = activeVeh.maxHp;
        activeVeh.onFire = false;
        activeVeh.waterDamaged = false;
      }
    }
    refreshDevMenuState();
    showToast(next ? 'Modo Dios: ACTIVADO' : 'Modo Dios: Desactivado', 1.8);
  }, [refreshDevMenuState, showToast]);

  const handleDevHealFull = useCallback(() => {
    const p = playerRef.current;
    p.hp = p.maxHp;
    p.stamina = 100;
    p.bustedProgress = 0;
    p.bustedDone = false;
    p.arrestGlobalCooldown = 0;
    p.ragdoll = undefined;
    p.euphoria = undefined;
    p.knockTimer = 0;
    const activeVeh = p.vehicleId
      ? vehiclesRef.current.find((v) => v.id === p.vehicleId) ?? null
      : null;
    if (activeVeh) {
      activeVeh.hp = activeVeh.maxHp;
      resetVehiclePanelDamage(activeVeh);
      activeVeh.onFire = false;
      activeVeh.waterDamaged = false;
    }
    refreshDevMenuState();
    showToast('Salud y Stamina al 100%', 1.8);
  }, [refreshDevMenuState, showToast]);

  const handleDevAddCash = useCallback(
    (amount: number) => {
      playerRef.current.cash += amount;
      refreshDevMenuState();
      showToast(`+$${amount.toLocaleString('en-US')} COP`, 1.6);
    },
    [refreshDevMenuState, showToast]
  );

  const handleDevGiveAmmo = useCallback(() => {
    const p = playerRef.current;
    if ((p.equippedWeapon ?? 'unarmed') === 'unarmed') {
      p.equippedWeapon = 'pistol';
    }
    p.pistolAmmo = p.pistolMagSize ?? PISTOL_MAG_SIZE;
    p.molotovAmmo = p.molotovMaxAmmo ?? MOLOTOV_MAX_AMMO;
    p.grenadeAmmo = p.grenadeMaxAmmo ?? GRENADE_MAX_AMMO;
    refreshDevMenuState();
    showToast('Munición, Molotovs y Granadas al máximo', 1.8);
  }, [refreshDevMenuState, showToast]);

  const handleDevSetWantedLevel = useCallback(
    (level: number) => {
      const p = playerRef.current;
      const clamped = Math.max(0, Math.min(5, Math.round(level)));
      p.wantedLevel = clamped;
      p.wantedState = clamped > 0 ? 'active' : 'none';
      p.wantedTimer = 0;
      p.wantedDispatchLeft = 0;
      p.wantedEscaping = false;
      p.wantedEvadeProgress = 0;
      if (clamped === 0) {
        p.crimeLat = null;
        p.crimeLng = null;
        p.crimeRadiusM = 0;
        p.bustedProgress = 0;
        p.bustedDone = false;
        policeArrestSeqRef.current = null;
      }
      refreshDevMenuState();
      showToast(clamped === 0 ? 'Búsqueda policial limpiada' : `Nivel de búsqueda: ${clamped}★`, 1.8);
    },
    [refreshDevMenuState, showToast]
  );

  const lastRandomRampIdxRef = useRef<number>(-1);

  const handleDevTeleport = useCallback(
    (spot: DevTeleportSpot) => {
      const p = playerRef.current;
      const ll = metersXZToLatLng(spot.x, spot.z);
      const groundY = surfaceHeightAtXZ(spot.x, spot.z);
      p.lat = ll.lat;
      p.lng = ll.lng;
      p.heading = spot.heading;
      p.verticalY = 0;
      p.verticalVel = 0;
      p.speed = 0;
      const activeVeh = p.vehicleId
        ? vehiclesRef.current.find((v) => v.id === p.vehicleId) ?? null
        : null;
      if (activeVeh) {
        activeVeh.lat = ll.lat;
        activeVeh.lng = ll.lng;
        activeVeh.heading = spot.heading;
        activeVeh.bodyY = groundY;
        activeVeh.verticalY = 0;
        activeVeh.verticalVel = 0;
        activeVeh.speed = 0;
        activeVeh.lateralSpeed = 0;
        activeVeh.bodyPitch = 0;
        activeVeh.bodyRoll = 0;
        activeVeh.pitchVel = 0;
        activeVeh.rollVel = 0;
        activeVeh.yawVel = 0;
        activeVeh.fallen = false;
      }
      chaseCamStateRef.current.yaw = spot.heading;
      userOrbitOffsetRef.current = 0;
      refreshDevMenuState();
      showToast(`Teletransportado: ${spot.label}`, 2.0);
    },
    [refreshDevMenuState, showToast]
  );

  const handleDevTeleportRegion = useCallback(
    (region: { id: string; nombre: string; lat: number; lng: number }) => {
      const adapter = engineRef.current?.getValleAdapter();
      const applyTeleport = (resolvedGroundY: number | null) => {
        const p = playerRef.current;
        p.lat = region.lat;
        p.lng = region.lng;
        p.verticalY = 2.0;
        p.verticalVel = 0;
        p.fallTime = 0;
        p.speed = 0;
        p.airVx = undefined;
        p.airVz = undefined;
        const xz = latLngToMetersXZ(region.lat, region.lng);
        const groundY =
          resolvedGroundY !== null && Number.isFinite(resolvedGroundY)
            ? resolvedGroundY
            : surfaceHeightAtXZ(xz.x, xz.z);
        const activeVeh = p.vehicleId
          ? vehiclesRef.current.find((v) => v.id === p.vehicleId) ?? null
          : null;
        if (activeVeh) {
          activeVeh.lat = region.lat;
          activeVeh.lng = region.lng;
          activeVeh.bodyY = groundY;
          activeVeh.verticalY = 2.0;
          activeVeh.verticalVel = 0;
          activeVeh.speed = 0;
          activeVeh.lateralSpeed = 0;
          activeVeh.bodyPitch = 0;
          activeVeh.bodyRoll = 0;
          activeVeh.pitchVel = 0;
          activeVeh.rollVel = 0;
          activeVeh.yawVel = 0;
          activeVeh.fallen = false;
        }
        engineRef.current?.notifyPlayerTeleported(region.lat, region.lng, groundY + 2.0);
        userOrbitOffsetRef.current = 0;
        refreshDevMenuState();
        showToast(`Región: ${region.nombre} (+2 m)`, 2.2);
      };
      if (adapter) {
        showToast(`Cargando piso en ${region.nombre}…`, 2.0);
        void adapter.teleportFocus(region.lat, region.lng).then((res) => {
          if (!res.ok || !res.hasFloor || res.groundY === null) {
            showToast(`No hay piso disponible en ${region.nombre}`, 2.6);
            return;
          }
          applyTeleport(res.groundY);
        }).catch(() => {
          showToast(`No se pudo cargar ${region.nombre}`, 2.4);
        });
      } else {
        applyTeleport(null);
      }
    },
    [refreshDevMenuState, showToast]
  );

  useEffect(() => {
    if (!streamingOverlayOpen) return;
    const poll = () => {
      const adapter = engineRef.current?.getValleAdapter();
      setStreamingTelemetry(adapter ? adapter.getStreamingTelemetry() : null);
    };
    poll();
    const id = window.setInterval(poll, 250);
    return () => window.clearInterval(id);
  }, [streamingOverlayOpen]);

  const handleDevToggleShowJunctions = useCallback(() => {
    setShowJunctions((prev) => {
      const next = !prev;
      engineRef.current?.getValleAdapter()?.setShowJunctions(next);
      return next;
    });
  }, []);

  const handleDevToggleShowNursery = useCallback(() => {
    setShowNursery((prev) => {
      const next = !prev;
      engineRef.current?.getValleAdapter()?.setShowNursery(next);
      return next;
    });
  }, []);

  const handleDevToggleTreeLodColors = useCallback(() => {
    setShowTreeLodColors((prev) => {
      const next = !prev;
      engineRef.current?.getValleAdapter()?.setDebugTreeLodColors(next);
      return next;
    });
  }, []);

  const handleDevToggleRoadInspector = useCallback(() => {
    setShowRoadInspector((prev) => {
      const next = !prev;
      if (!next) setRoadInspectorHit(null);
      return next;
    });
  }, []);

  const handleDevToggleInvariantColors = useCallback(() => {
    setShowInvariantColors((prev) => {
      const next = !prev;
      const adapter = engineRef.current?.getValleAdapter();
      adapter?.setShowInvariantColors(next);
      if (next && adapter) {
        setInvariantSummary(adapter.getInvariantOverlaySummary());
      } else {
        setInvariantSummary({ tileKey: null, counts: {} });
      }
      return next;
    });
  }, []);

  const handleDevToggleUseDtm = useCallback(() => {
    setUseDtm((prev) => {
      const next = !prev;
      const adapter = engineRef.current?.getValleAdapter();
      adapter?.setUseDtm(next);
      return next;
    });
  }, []);

  const handleDevToggleRoadMode = useCallback(() => {
    const adapter = engineRef.current?.getValleAdapter();
    const current = adapter?.getRoadMode() ?? roadMode;
    const next: 'clasico' | 'skylines' | 'hibrido' =
      current === 'clasico' ? 'skylines' : current === 'skylines' ? 'hibrido' : 'clasico';
    if (next !== 'clasico' && experimentalRoadsRef.current) {
      experimentalRoadsRef.current = false;
      setExperimentalRoads(false);
    }
    setRoadMode(next);
    adapter?.setRoadMode(next);
  }, [roadMode]);

  const handleDevToggleExperimentalRoads = useCallback(() => {
    const next = !experimentalRoadsRef.current;
    experimentalRoadsRef.current = next;
    setExperimentalRoads(next);
    const adapter = engineRef.current?.getValleAdapter();
    adapter?.setExperimentalRoadsGlobal(next);
    if (next) {
      setRoadMode('clasico');
    }
    showToast(
      next
        ? 'Algoritmo de vías nuevo (experimental) activado'
        : 'Algoritmo de vías clásico restaurado'
    );
  }, [showToast]);

  const handleOpenLabMode = useCallback(() => {
    try {
      document.exitPointerLock?.();
    } catch {
      // Ignore pointer lock exit errors
    }
    setDevMenuOpen(false);
    if (onOpenStandaloneLabRef.current) {
      onOpenStandaloneLabRef.current();
    }
  }, []);

  const handleExitLabMode = useCallback(() => {
    const engine = engineRef.current;
    const adapter = engine?.getValleAdapter();
    labControllerRef.current?.exit();
    engine?.setLabModeController(null);
    adapter?.notifyPausedState(false);
    labModeOpenRef.current = false;
    setLabModeOpen(false);
  }, []);

  useEffect(() => {
    if (!labModeOpen) return;
    const ctrl = labControllerRef.current;
    if (!ctrl) return;
    const onPointerDown = (e: PointerEvent) => ctrl.handlePointerDown(e);
    const onPointerMove = (e: PointerEvent) => ctrl.handlePointerMove(e);
    const onPointerUp = (e: PointerEvent) => ctrl.handlePointerUp(e);
    const onWheel = (e: WheelEvent) => ctrl.handleWheel(e);
    const onKeyDown = (e: KeyboardEvent) => ctrl.handleKeyDown(e);
    const onKeyUp = (e: KeyboardEvent) => ctrl.handleKeyUp(e);
    const onContextMenu = (e: MouseEvent) => e.preventDefault();
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('wheel', onWheel, { passive: true });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('contextmenu', onContextMenu);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('contextmenu', onContextMenu);
    };
  }, [labModeOpen]);

  useEffect(() => {
    return () => {
      if (labControllerRef.current) {
        engineRef.current?.setLabModeController(null);
        labControllerRef.current.dispose();
        labControllerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!showRoadInspector || selectedMapId !== 'aburra') return;
    let lastMs = 0;
    const onMove = (e: PointerEvent) => {
      const now = performance.now();
      if (now - lastMs < 80) return;
      lastMs = now;
      const adapter = engineRef.current?.getValleAdapter();
      if (!adapter) return;
      const ndcX = (e.clientX / window.innerWidth) * 2 - 1;
      const ndcY = -(e.clientY / window.innerHeight) * 2 + 1;
      setRoadInspectorHit(adapter.inspectAtNdc(ndcX, ndcY));
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, [showRoadInspector, selectedMapId]);

  useEffect(() => {
    if (!showInvariantColors || selectedMapId !== 'aburra') return;
    const id = window.setInterval(() => {
      const adapter = engineRef.current?.getValleAdapter();
      if (adapter) setInvariantSummary(adapter.getInvariantOverlaySummary());
    }, 500);
    return () => window.clearInterval(id);
  }, [showInvariantColors, selectedMapId]);

  const handleDevClearTreeCache = useCallback(() => {
    const adapter = engineRef.current?.getValleAdapter();
    if (!adapter) return;
    void adapter.clearTreeCache().then((ok) => {
      showToast(ok ? 'Caché de árboles borrada' : 'No se pudo borrar la caché de árboles');
    });
  }, [showToast]);

  const handleDevClearGeometryCache = useCallback(() => {
    const adapter = engineRef.current?.getValleAdapter();
    if (!adapter) return;
    void adapter.clearGeometryCache().then((ok) => {
      showToast(ok ? 'Caché de geometría borrada' : 'No se pudo borrar la caché de geometría');
    });
  }, [showToast]);

  const handleDevTeleportRandomRamp = useCallback(() => {
    const ramps = getActiveOutskirtsRamps();
    if (ramps.length === 0) return;
    let idx = Math.floor(Math.random() * ramps.length);
    if (ramps.length > 1 && idx === lastRandomRampIdxRef.current) {
      idx = (idx + 1 + Math.floor(Math.random() * (ramps.length - 1))) % ramps.length;
    }
    lastRandomRampIdxRef.current = idx;
    const ramp = ramps[idx];
    handleDevTeleport({
      id: ramp.id,
      label: `Rampa #${idx + 1} (altura ${ramp.heightM.toFixed(1)} m)`,
      x: ramp.approachX,
      z: ramp.approachZ,
      heading: ramp.heading,
    });
    setDevMenuOpen(false);
  }, [handleDevTeleport]);

  const handleDevRegenerateRamps = useCallback(() => {
    const ramps = regenerateActiveOutskirtsRamps();
    worldPropsRef.current?.rebuildRamps?.();
    lastRandomRampIdxRef.current = -1;
    showToast(`${ramps.length} rampas aleatorias regeneradas en las afueras`, 2.2);
  }, [showToast]);

  const handleDevTeleportPoint = useCallback(
    (dest: LatLng, label: string) => {
      const adapter = engineRef.current?.getValleAdapter();
      const applyTeleport = (targetLL: LatLng, resolvedGroundY: number) => {
        const p = playerRef.current;
        p.lat = targetLL.lat;
        p.lng = targetLL.lng;
        p.verticalY = 2.0;
        p.verticalVel = 0;
        p.fallTime = 0;
        p.speed = 0;
        p.airVx = undefined;
        p.airVz = undefined;
        p.ragdoll = undefined;
        const activeVeh = p.vehicleId
          ? vehiclesRef.current.find((v) => v.id === p.vehicleId) ?? null
          : null;
        if (activeVeh) {
          activeVeh.lat = targetLL.lat;
          activeVeh.lng = targetLL.lng;
          activeVeh.bodyY = resolvedGroundY;
          activeVeh.verticalY = 2.0;
          activeVeh.verticalVel = 0;
          activeVeh.speed = 0;
          activeVeh.lateralSpeed = 0;
          activeVeh.bodyPitch = 0;
          activeVeh.bodyRoll = 0;
          activeVeh.pitchVel = 0;
          activeVeh.rollVel = 0;
          activeVeh.yawVel = 0;
          activeVeh.fallen = false;
        }
        engineRef.current?.notifyPlayerTeleported(
          targetLL.lat,
          targetLL.lng,
          resolvedGroundY + 2.0
        );
        userOrbitOffsetRef.current = 0;
        setMapModalOpen(false);
        setMapModalMode('gps');
        refreshDevMenuState();
        showToast(`Teletransportado: ${label} (+2 m)`, 2.2);
      };

      if (adapter) {
        showToast(`Verificando vía y piso en ${label}…`, 2.2);
        void adapter
          .teleportFocus(dest.lat, dest.lng)
          .then((res) => {
            if (!res.ok || !res.hasFloor || res.groundY === null || !Number.isFinite(res.groundY)) {
              showToast(
                res.reason === 'not_playable'
                  ? 'Esa zona no tiene piso disponible en el mapa'
                  : 'No se encontró piso sólido en ese punto',
                2.8
              );
              return;
            }
            const roadLabel = res.roadName ? `${res.roadName} · ${label}` : label;
            applyTeleport({ lat: res.lat, lng: res.lng }, res.groundY);
            if (res.roadName) {
              showToast(`Teletransportado: ${roadLabel} (+2 m)`, 2.2);
            }
          })
          .catch(() => {
            showToast(`No se pudo cargar piso en ${label}`, 2.6);
          });
      } else {
        const p = playerRef.current;
        const xz = latLngToMetersXZ(dest.lat, dest.lng);
        const hit = findNearestDrivableSegmentXZ(xz.x, xz.z);
        const targetX = hit ? hit.projX : xz.x;
        const targetZ = hit ? hit.projZ : xz.z;
        const safe = pushPointOutOfWorld(targetX, targetZ, p.vehicleId ? 1.6 : 0.65);
        const safeLL = metersXZToLatLng(safe.x, safe.z);
        const groundY = surfaceHeightAtXZ(safe.x, safe.z);
        if (!Number.isFinite(groundY)) {
          showToast('No se encontró piso sólido en ese punto', 2.6);
          return;
        }
        applyTeleport(safeLL, groundY);
      }
    },
    [refreshDevMenuState, showToast]
  );

  const handleOpenMap = useCallback(() => {
    document.exitPointerLock?.();
    audioRef.current.silenceLoops();
    keysHeldRef.current = {};
    lookBehindRef.current = false;
    draggingLookRef.current.active = false;
    setSettingsModalOpen(false);
    setDevMenuOpen(false);
    setMapModalMode('gps');
    setMapModalOpen(true);
  }, []);

  const handleOpenDevTeleportMap = useCallback(() => {
    document.exitPointerLock?.();
    audioRef.current.silenceLoops();
    keysHeldRef.current = {};
    lookBehindRef.current = false;
    draggingLookRef.current.active = false;
    setSettingsModalOpen(false);
    setDevMenuOpen(false);
    setMapModalMode('teleport');
    setMapModalOpen(true);
  }, []);

  const handleCloseSettings = useCallback(() => {
    settingsModalOpenRef.current = false;
    settingsCapturingRef.current = false;
    setSettingsModalOpen(false);
  }, []);

  const handleOpenSettings = useCallback(() => {
    try {
      document.exitPointerLock?.();
    } catch {
      // Ignore pointer lock errors in restricted iframe/browser states
    }
    try {
      audioRef.current.silenceLoops();
    } catch {
      // Ignore audio teardown errors so options always open
    }
    keysHeldRef.current = {};
    mouseButtonsHeldRef.current = {};
    mouseButtonJustPressedRef.current = {};
    lookBehindRef.current = false;
    draggingLookRef.current.active = false;
    setMapModalOpen(false);
    setDevMenuOpen(false);
    setPerfTelemetry({ ...perfTelemetryRef.current });
    settingsModalOpenRef.current = true;
    setSettingsModalOpen(true);
  }, []);

  const handleChangeGraphicsSettings = useCallback((next: GraphicsSettings) => {
    graphicsSettingsRef.current = next;
    budgetsRef.current = computeEffectiveBudgets(next);
    setGraphicsSettings(next);
    saveGraphicsSettings(next);
  }, []);

  const handleChangeDisplaySettings = useCallback((next: DisplaySettings) => {
    const prevRes = displaySettingsRef.current.fullscreenResolution;
    displaySettingsRef.current = next;
    setDisplaySettings(next);
    saveDisplaySettings(next);
    if (prevRes !== next.fullscreenResolution && typeof window !== 'undefined') {
      window.dispatchEvent(new Event('resize'));
    }
  }, []);

  const handleChangeAudioSettings = useCallback((next: AudioSettings) => {
    setAudioSettings(next);
    saveAudioSettings(next);
    audioRef.current.applySettings(next);
    radioPlayerRef.current.applyAudioSettings(next);
  }, []);

  const handleChangePcControls = useCallback((next: PcControlsSettings) => {
    setPcControls(next);
    savePcControls(next);
  }, []);

  const handleChangeGamepadControls = useCallback((next: GamepadControlsSettings) => {
    setGamepadControls(next);
    gamepadControlsRef.current = next;
    saveGamepadControls(next);
    if (!next.vibration && typeof navigator !== 'undefined' && navigator.getGamepads) {
      try {
        const pads = navigator.getGamepads();
        for (let i = 0; i < pads.length; i++) {
          if (pads[i]?.connected) triggerGamepadRumble(i, 30, 0, 0);
        }
      } catch {
        // Ignore browsers blocking gamepad enumeration
      }
    }
  }, []);

  const handleDevToggleVibration = useCallback(() => {
    const current = gamepadControlsRef.current;
    const nextEnabled = !current.vibration;
    handleChangeGamepadControls({ ...current, vibration: nextEnabled });
    showToast(nextEnabled ? 'Vibración activada' : 'Vibración desactivada', 1.6);
  }, [handleChangeGamepadControls, showToast]);

  const handleDevToggleRecording = useCallback(() => {
    const rec = gameRecorderRef.current;
    if (rec.isRecording()) {
      setIsRecording(false);
      setRecordingElapsedSec(0);
      void rec.stop().then((result) => {
        if (result.saved) {
          showToast('Grabación 720p guardada', 2.4);
        } else {
          showToast('No se capturó vídeo', 2.2);
        }
      });
      return;
    }

    audioRef.current.unlock();
    const audioStream = audioRef.current.getRecordingAudioStream();
    const res = rec.start(audioStream);
    if (!res.ok) {
      showToast(res.error ?? 'No se pudo iniciar la grabación', 2.6);
      return;
    }
    setRecordingElapsedSec(0);
    setIsRecording(true);
    showToast('Grabando en 720p…', 1.8);
  }, [showToast]);

  const handleDevTakeScreenshot = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) {
      showToast('Motor 3D no disponible', 2.0);
      return;
    }
    void engine.requestDebugScreenshot(selectedMapId).then((res) => {
      if (res.saved) {
        const p = res.data?.player;
        const aim = res.data?.target;
        const msg = aim
          ? `Screenshot: (${p?.x.toFixed(0)},${p?.z.toFixed(0)}) → (${aim.x.toFixed(0)},${aim.z.toFixed(0)})`
          : `Screenshot guardado: ${res.filename ?? 'PNG'}`;
        showToast(msg, 3.0);
      } else {
        showToast(res.summary || 'No se pudo guardar screenshot', 2.4);
      }
    });
  }, [selectedMapId, showToast]);

  useEffect(() => {
    if (!isRecording) return;
    const timer = window.setInterval(() => {
      setRecordingElapsedSec(gameRecorderRef.current.getElapsedSec());
    }, 500);
    return () => window.clearInterval(timer);
  }, [isRecording]);

  useEffect(() => {
    const rec = gameRecorderRef.current;
    return () => {
      rec.dispose();
    };
  }, []);

  const handleResetOptionsTab = useCallback(
    (tab: OptionsTabId) => {
      if (tab === 'display') {
        const defDisp = getDefaultDisplaySettings();
        const prevRes = displaySettingsRef.current.fullscreenResolution;
        displaySettingsRef.current = defDisp;
        setDisplaySettings(defDisp);
        saveDisplaySettings(defDisp);
        if (prevRes !== defDisp.fullscreenResolution && typeof window !== 'undefined') {
          window.dispatchEvent(new Event('resize'));
        }
        const defG = getDefaultGraphicsSettings(isSoftwareGlRef.current);
        setGraphicsSettings((prev) => {
          const next: GraphicsSettings = {
            ...prev,
            fpsCap: defG.fpsCap,
            showFpsCounter: defG.showFpsCounter,
          };
          saveGraphicsSettings(next);
          return next;
        });
        showToast('Opciones de pantalla restablecidas', 1.8);
      } else if (tab === 'graphics') {
        const def = getDefaultGraphicsSettings(isSoftwareGlRef.current);
        setGraphicsSettings((prev) => {
          const next: GraphicsSettings = {
            ...def,
            fpsCap: prev.fpsCap,
            showFpsCounter: prev.showFpsCounter,
          };
          saveGraphicsSettings(next);
          return next;
        });
        showToast('Opciones gráficas restablecidas', 1.8);
      } else if (tab === 'audio') {
        const def = getDefaultAudioSettings();
        setAudioSettings(def);
        saveAudioSettings(def);
        audioRef.current.applySettings(def);
        radioPlayerRef.current.applyAudioSettings(def);
        showToast('Opciones de sonido restablecidas', 1.8);
      } else if (tab === 'pc') {
        const def = getDefaultPcControls();
        setPcControls(def);
        savePcControls(def);
        showToast('Controles de PC restablecidos', 1.8);
      } else if (tab === 'gamepad') {
        const def = getDefaultGamepadControls();
        setGamepadControls(def);
        saveGamepadControls(def);
        showToast('Controles de mando restablecidos', 1.8);
      }
    },
    [showToast]
  );

  const handleToggleFullscreen = useCallback(() => {
    if (typeof document === 'undefined') return;
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => undefined);
    } else {
      const targetEl = document.documentElement;
      if (targetEl?.requestFullscreen) {
        targetEl.requestFullscreen().catch(() => {
          showToast('Pantalla completa bloqueada por el navegador', 2.0);
        });
      }
    }
  }, [showToast]);

  const handleClearWaypoint = useCallback(() => {
    customWaypointRef.current = null;
    minimapLiveRef.current.customWaypoint = null;
    setCustomWaypointUi(null);
    showToast('Destino GPS cancelado', 1.8);
  }, [showToast]);

  const handleSelectCustomDestination = useCallback(
    (dest: LatLng, label: string) => {
      const origin = { lat: playerRef.current.lat, lng: playerRef.current.lng };
      const offlineRoute =
        selectedMapId === 'aburra'
          ? (() => {
              const r = getActiveMap().roads.shortestPath(origin, dest);
              return r.length >= 2 ? r : [origin, dest];
            })()
          : buildGpsRoute(origin, dest);
      const wp: CustomWaypoint = {
        lat: dest.lat,
        lng: dest.lng,
        label,
        routePath: offlineRoute,
      };
      customWaypointRef.current = wp;
      minimapLiveRef.current.customWaypoint = wp;
      setCustomWaypointUi({ ...wp });
      audioRef.current.playMissionChime(false);
      showToast(`Ruta GPS trazada: ${label}`, 2.6);
    },
    [selectedMapId, showToast]
  );

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') {
      startGame(false);
      const wParam = params.get('weather');
      if (wParam && (isActiveWeatherType(wParam) || wParam === 'rain' || wParam === 'fog')) {
        weatherRef.current.current = wParam;
        weatherRef.current.next = wParam;
        weatherRef.current.blend = 1;
        weatherRef.current.cycleTimer = 999;
        puddleWetnessRef.current = getInitialWetnessForWeather(wParam);
        const curH = weatherRigRef.current?.getSolarTimeHours() ?? 11.0;
        lastRainAmountRef.current = computeSolarLightingState(curH, weatherRef.current).rainAmount;
      }
      if (params.get('lights') === '1') {
        headlightsManualRef.current = true;
      }
      const driveParam = params.get('drive');
      if (driveParam === '1' || driveParam === 'moto') {
        const wantMoto = driveParam === 'moto';
        const p = playerRef.current;
        const vs = vehiclesRef.current;
        let bestVeh: Vehicle | null = null;
        let bestDist = Infinity;
        for (let i = 0; i < vs.length; i++) {
          const v = vs[i];
          if (v.hp <= 0) continue;
          if (wantMoto ? (v.kind !== 'moto' && v.kind !== 'police_moto') : (v.kind === 'moto' || v.kind === 'police_moto')) continue;
          const d = haversineMeters(p, v);
          if (d < bestDist) {
            bestDist = d;
            bestVeh = v;
          }
        }
        if (bestVeh) {
          bestVeh.occupiedBy = 'player';
          bestVeh.doorLocked = false;
          bestVeh.wasEverOccupied = true;
          if (bestVeh.kind === 'police') {
            bestVeh.maxSpeed = 36;
            bestVeh.accel = 10.4;
            bestVeh.turnRate = 2.6;
          }
          bestVeh.speed = 0;
          bestVeh.lateralSpeed = 0;
          bestVeh.fallen = false;
          bestVeh.fallAngle = 0;
          p.vehicleId = bestVeh.id;
          p.lat = bestVeh.lat;
          p.lng = bestVeh.lng;
          p.heading = bestVeh.heading;
          chaseCamStateRef.current.yaw = bestVeh.heading;
        }
      }
      const riverParam = params.get('river');
      if (riverParam === '1' || riverParam === 'swim') {
        const p = playerRef.current;
        if (p.vehicleId) {
          const riverVeh = vehiclesRef.current.find((v) => v.id === p.vehicleId);
          if (riverVeh) {
            const carX = riverParam === 'swim' ? 158 : 174;
            const carSpot = metersXZToLatLng(carX, 52);
            riverVeh.lat = carSpot.lat;
            riverVeh.lng = carSpot.lng;
            riverVeh.heading = Math.PI;
            riverVeh.bodyY = surfaceHeightAtXZ(carX, 52);
            p.lat = carSpot.lat;
            p.lng = carSpot.lng;
            p.heading = Math.PI;
            chaseCamStateRef.current.yaw = Math.PI;
          }
        } else {
          const footX = riverParam === 'swim' ? 158 : 168;
          const bankSpot = metersXZToLatLng(footX, 52);
          p.vehicleId = null;
          p.lat = bankSpot.lat;
          p.lng = bankSpot.lng;
          p.heading = Math.PI;
          chaseCamStateRef.current.yaw = Math.PI;
        }
      }
      if (params.get('testRagdoll') === '1') {
        const p = playerRef.current;
        const peds = pedestriansRef.current;
        const px = lngToX(p.lng);
        const pz = latToZ(p.lat);
        const fx = Math.cos(p.heading);
        const fz = Math.sin(p.heading);
        for (let i = 0; i < peds.length; i++) {
          const ped = peds[i];
          const dx = lngToX(ped.lng) - px;
          const dz = latToZ(ped.lat) - pz;
          if (dx * dx + dz * dz < 900) {
            if (!ped.ragdoll || ped.ragdoll.phase === 'none') {
              ped.state = 'ko';
              ped.koTimer = 60;
              ped.hp = 0;
              ped.ragdoll = triggerRagdoll(ped, {
                vx: fx * 8.5,
                vy: 3.0,
                vz: fz * 8.5,
                spinRate: 3.2,
                impactZone: 'bumper_legs',
                impactDirX: fx,
                impactDirY: 0.25,
                impactDirZ: fz,
                impactStrength: 9.0,
                holdDurationSec: 60,
                alive: false,
              });
            }
          }
        }
      }
      if (params.get('testEuphoria') === '1') {
        const p = playerRef.current;
        const peds = pedestriansRef.current;
        p.equippedWeapon = 'pistol';
        p.vehicleId = null;
        const px = lngToX(p.lng);
        const pz = latToZ(p.lat);
        const fx = Math.cos(p.heading);
        const fz = Math.sin(p.heading);
        const rx = -fz;
        const rz = fx;
        const zoneSpecs: ReadonlyArray<{
          latOff: number;
          dist: number;
          relY: number;
          rightOff: number;
          fatal: boolean;
        }> = [
          { latOff: -1.5, dist: 5.0, relY: 0.85, rightOff: 0.0, fatal: false }, // abdomen gut clutch
          { latOff: 0.0, dist: 4.5, relY: 1.08, rightOff: 0.22, fatal: false }, // right shoulder twist
          { latOff: 1.5, dist: 5.0, relY: 1.12, rightOff: 0.0, fatal: true }, // fatal chest flail_back blend
        ];
        const count = Math.min(zoneSpecs.length, peds.length);
        for (let i = 0; i < count; i++) {
          const ped = peds[i];
          const spec = zoneSpecs[i];
          const tx = px + fx * spec.dist + rx * spec.latOff;
          const tz = pz + fz * spec.dist + rz * spec.latOff;
          const ll = metersXZToLatLng(tx, tz);
          ped.lat = ll.lat;
          ped.lng = ll.lng;
          ped.heading = p.heading + Math.PI; // face shooter
          ped.ragdoll = undefined;
          ped.euphoria = undefined;
          ped.state = 'walk';
          ped.hp = spec.fatal ? 40 : 200;
          ped.maxHp = 200;
          const pgy = groundHeightAtXZ(tx, tz) + 0.14;
          const pedRightX = -Math.sin(ped.heading);
          const pedRightZ = Math.cos(ped.heading);
          const hx = tx + pedRightX * spec.rightOff;
          const hz = tz + pedRightZ * spec.rightOff;
          const seed = (i === 0 ? 0.2 : i === 1 ? 0.42 : 0.14);
          let callIdx = 0;
          const seededRng = () => (seed + (callIdx++ * 0.27)) % 1;
          applyWeaponShotImpact(
            {
              kind: 'ped',
              distance: spec.dist,
              x: hx,
              y: pgy + spec.relY,
              z: hz,
              nx: -fx,
              ny: 0,
              nz: -fz,
              targetId: ped.id,
              isHeadshot: false,
            },
            px,
            pz,
            p,
            vehiclesRef.current,
            peds,
            seededRng,
            { isAimed: true }
          );
        }
      }
    }
  }, [startGame]);

  const triggerQuickWeaponCycle = useCallback(() => {
    const curW = playerRef.current.equippedWeapon ?? 'unarmed';
    const nextW = cycleNextWeapon(curW);
    playerRef.current.equippedWeapon = nextW;
    if (isThrowableWeapon(nextW)) {
      topThrowableRef.current = nextW;
    }
    audioRef.current.playWeaponSwitch();
    quickWeaponBadgeRef.current = { weapon: nextW, timer: QUICK_WEAPON_BADGE_SEC };
    if (weaponWheelRef.current.open) {
      weaponWheelRef.current.open = false;
      setWeaponWheelUi((prev) => ({
        ...prev,
        open: false,
        selected: nextW,
        topSlotWeapon: topThrowableRef.current,
      }));
    }
  }, []);

  const switchTopThrowable = useCallback(() => {
    const nextTop = toggleThrowableWeapon(topThrowableRef.current);
    topThrowableRef.current = nextTop;
    audioRef.current.playWeaponSwitch();

    if (weaponWheelRef.current.open) {
      const wState = weaponWheelRef.current;
      wState.topSlotWeapon = nextTop;
      if (isThrowableWeapon(wState.selected)) {
        wState.selected = nextTop;
      }
      wState.lastSyncMs = performance.now();
      setWeaponWheelUi({
        open: true,
        selected: wState.selected,
        topSlotWeapon: nextTop,
        dx: wState.dx,
        dy: wState.dy,
        ammo: playerRef.current.pistolAmmo ?? PISTOL_MAG_SIZE,
        magSize: playerRef.current.pistolMagSize ?? PISTOL_MAG_SIZE,
        molotovAmmo: playerRef.current.molotovAmmo ?? MOLOTOV_INITIAL_AMMO,
        molotovMaxAmmo: playerRef.current.molotovMaxAmmo ?? MOLOTOV_MAX_AMMO,
        grenadeAmmo: playerRef.current.grenadeAmmo ?? GRENADE_INITIAL_AMMO,
        grenadeMaxAmmo: playerRef.current.grenadeMaxAmmo ?? GRENADE_MAX_AMMO,
      });
    } else if (isThrowableWeapon(playerRef.current.equippedWeapon ?? 'unarmed')) {
      playerRef.current.equippedWeapon = nextTop;
      quickWeaponBadgeRef.current = { weapon: nextTop, timer: QUICK_WEAPON_BADGE_SEC };
      forceHudSyncRef.current = true;
    }
  }, []);

  const inputControllerRef = useRef<InputController | null>(null);
  const inputHooks = {
    phaseRef,
    playerRef,
    pcControlsRef,
    mapModalOpenRef,
    settingsModalOpenRef,
    settingsCapturingRef,
    devMenuOpenRef,
    labModeOpenRef,
    zTargetActiveRef,
    policeArrestSeqRef,
    arrestQteBounceRef,
    headlightsManualRef,
    reloadRequestedRef,
    steerInputRef,
    userOrbitOffsetRef,
    cameraPitchRef,
    cameraZoomOffsetRef,
    orbitIdleTimeRef,
    keysHeldRef,
    justPressedRef,
    lookBehindRef,
    mouseButtonsHeldRef,
    mouseButtonJustPressedRef,
    draggingLookRef,
    wheelLastPointerRef,
    mouseAimMovedRef,
    activeInputDeviceRef,
    lastKbmKindRef,
    gamepadIndexRef,
    gamepadStatusRef,
    topThrowableRef,
    weaponWheelRef,
    radioWheelRef,
    radioWheelSyncedRef,
    radioPlayerRef,
    unlockAudio: () => audioRef.current.unlock(),
    silenceAudioLoops: () => audioRef.current.silenceLoops(),
    playWeaponSwitch: () => audioRef.current.playWeaponSwitch(),
    onToggleFullscreen: handleToggleFullscreen,
    onFullscreenChange: (fs: boolean) => setIsFullscreen(fs),
    onCloseSettingsModal: () => setSettingsModalOpen(false),
    onCloseMapModal: () => {
      setMapModalOpen(false);
      setMapModalMode('gps');
    },
    onCloseDevMenu: () => setDevMenuOpen(false),
    onToggleDevMenu: handleToggleDevMenu,
    onStartGame: () => startGame(),
    onOpenMap: handleOpenMap,
    onOpenSettings: handleOpenSettings,
    onTogglePause: togglePause,
    onResetWorld: (targetPhase: GamePhase) => {
      if (targetPhase === 'title') {
        handleReturnToTitle();
      } else {
        resetWorld(targetPhase);
      }
    },
    onSwitchTopThrowable: switchTopThrowable,
    onCycleWeather: handleCycleWeather,
    onCycleCamera: handleCycleCamera,
    onToggleMute: handleToggleMute,
    onTriggerQuickWeaponCycle: triggerQuickWeaponCycle,
    onShowToast: showToast,
    onSetWeaponWheelUi: setWeaponWheelUi,
    onSetRadioWheelUi: (next: unknown) =>
      setRadioWheelUi(next as Parameters<typeof setRadioWheelUi>[0]),
    onGamepadStatusChanged: (status: {
      connected: boolean;
      profile: GamepadProfile;
      label: string;
    }) => {
      hudStore.set((prev) => ({
        ...prev,
        gamepadConnected: status.connected,
        gamepadProfile: status.profile,
        gamepadLabel: status.label,
      }));
    },
    getLookSensitivityScale: () =>
      playerRef.current.equippedWeapon === 'binoculars' && weaponVisualStateRef.current.activelyAiming
        ? Math.max(0.14, Math.min(1, chaseCamStateRef.current.fov / 58))
        : 1,
  };
  if (inputControllerRef.current === null) {
    inputControllerRef.current = new InputController(inputHooks);
  } else {
    inputControllerRef.current.updateHooks(inputHooks);
  }

  useEffect(() => {
    if (!hudGamepadConnected) {
      clearGamepadMenuFocus();
      return;
    }
    const selector = settingsModalOpen
      ? '[data-gp-menu="graphics"]'
      : mapModalOpen
      ? null
      : devMenuOpen
      ? '[data-gp-menu="dev"]'
      : hudPhase === 'title'
      ? '[data-gp-menu="title"]'
      : hudPhase === 'paused' || hudPhase === 'gameover'
      ? '[data-gp-menu="status"]'
      : null;

    if (!selector) {
      clearGamepadMenuFocus();
      return;
    }
    const raf = requestAnimationFrame(() => {
      const container = document.querySelector<HTMLElement>(selector);
      if (container) ensureDefaultGamepadFocus(container);
    });
    return () => cancelAnimationFrame(raf);
  }, [hudGamepadConnected, hudPhase, mapModalOpen, settingsModalOpen, devMenuOpen]);

  const actionsRef = useRef({
    startGame,
    togglePause,
    handleCycleCamera,
    handleOpenMap,
    resetWorld,
    toggleDevMenu: handleToggleDevMenu,
    refreshDevMenuState,
  });
  actionsRef.current = {
    startGame,
    togglePause,
    handleCycleCamera,
    handleOpenMap,
    resetWorld,
    toggleDevMenu: handleToggleDevMenu,
    refreshDevMenuState,
  };

  const handleReturnToTitle = useCallback(() => {
    try {
      document.exitPointerLock?.();
    } catch {
      // Ignore pointer lock exit errors
    }
    phaseRef.current = 'title';
    setMapModalOpen(false);
    setSettingsModalOpen(false);
    setDevMenuOpen(false);
    keysHeldRef.current = {};
    lookBehindRef.current = false;
    steerInputRef.current = 0;
    try {
      audioRef.current.silenceLoops();
    } catch {
      // Ignore audio teardown errors
    }
    try {
      radioPlayerRef.current.setPlaybackActive(false);
    } catch {
      // Ignore radio teardown errors
    }
    try {
      engineRef.current?.dispose();
    } catch {
      // Ignore WebGL/engine teardown errors so navigation back to title never blocks
    } finally {
      engineRef.current = null;
      syncBodyState('title');
      hudStore.set((prev) => ({
        ...prev,
        phase: 'title',
        customWaypoint: null,
        endReason: null,
        toastText: null,
        vehicleBanner: null,
        zoneBanner: null,
      }));
      onReturnToTitleRef.current();
    }
  }, [syncBodyState]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    let engine: GameEngine | null = null;
    const mapLabel = selectedMapId === 'aburra' ? 'Valle de Aburrá 1:1' : 'Caldas clásico';
    phaseRef.current = 'title';
    hudStore.set((prev) => ({ ...prev, phase: 'title', endReason: null }));
    onLoadProgressRef.current?.(0.08, `Preparando ${mapLabel}…`);

    const rafId = requestAnimationFrame(() => {
      if (cancelled) return;
      try {
        engine = new GameEngine(canvas, {
      selectedMapId,
      onProgress: (progress, label) => {
        if (!cancelled) {
          onLoadProgressRef.current?.(progress, label);
        }
      },
      onGraphicsSettingsInit: setGraphicsSettings,
      speechBubbleRefs,
      speechBoxRefs,
      speechTailRefs,
      speechSizerRefs,
      speechMsgWrapRefs,
      speechTextRefs,
      speechCaretRefs,
      speechRoleRefs,
      zTargetActiveRef,
      zTargetLockedPedIdRef,
      zTargetDofElRef,
      zTargetDofMaskKeyRef,
      zTargetDofActiveRef,
      zTargetDofHideTimerRef,
      playerBubbleElRef,
      playerBubbleBoxRef,
      playerBubbleTagRef,
      playerBubbleSizerRef,
      playerBubbleTextRef,
      playerBubbleCaretRef,
      playerBubbleTailRef,
      playerTypewriterCacheRef,
      playerLastUtteranceIdRef,
      npcTypewriterCachesRef,
      npcLastBubbleKeysRef,
      setMapModalOpen,
      setSettingsModalOpen,
      setPerfTelemetry,
      setCustomWaypointUi,
      mapModalOpenRef,
      settingsModalOpenRef,
      devMenuOpenRef,
      devComboBoxRef,
      devComboBarRef,
      devComboLabelRef,
      settingsCapturingRef,
      noclipRef,
      noclipSpeedRef,
      godModeRef,
      weatherRigRef,
      dynamicLightPool3dRef,
      fireFx3dRef,
      molotovProjectilesRef,
      molotovZonesRef,
      molotovArcScratchRef,
      molotovAimPreviewActiveRef,
      hijackSeqRef,
      vehicleApproachRef,
      exitSeqRef,
      policeArrestSeqRef,
      arrestQteElRef,
      arrestQteRingRef,
      arrestQteTimeRingRef,
      arrestQteKeyRef,
      arrestQteLabelRef,
      arrestQteTimeRef,
      arrestQteIconRefs,
      arrestQteLastIconRef,
      arrestQteBounceRef,
      lastKbmKindRef,
      graphicsSettingsRef,
      displaySettingsRef,
      pcControlsRef,
      gamepadControlsRef,
      budgetsRef,
      isSoftwareGlRef,
      perfTelemetryRef,
      streamIdCounterRef,
      lastStreamRef,
      phaseRef,
      cameraPresetRef,
      chaseCamStateRef,
      userOrbitOffsetRef,
      cameraPitchRef,
      cameraZoomOffsetRef,
      orbitIdleTimeRef,
      lookBehindRef,
      headlightsManualRef,
      steerInputRef,
      throttleInputRef,
      draggingLookRef,
      mouseAimMovedRef,
      playerRef,
      vehiclesRef,
      pedestriansRef,
      trafficSignalPolesRef,
      customWaypointRef,
      placesRef,
      minimapLiveRef,
      weatherRef,
      audioRef,
      radioPlayerRef,
      worldPropsRef,
      maxAnisotropyRef,
      particles3dRef,
      puddleField3dRef,
      puddleWetnessRef,
      lastRainAmountRef,
      footSplashCooldownRef,
      puddleAudioCooldownRef,
      wheelSplashCooldownsRef,
      npcSplashCooldownsRef,
      bulletDecals3dRef,
      wheelLastPointerRef,
      radioWheelSyncedRef,
      topThrowableRef,
      setWeaponWheelUi,
      weaponWheelRef,
      setRadioWheelUi,
      radioWheelRef,
      mouseButtonsHeldRef,
      mouseButtonJustPressedRef,
      reloadRequestedRef,
      quickWeaponBadgeRef,
      weaponVisualStateRef,
      traumaRef,
      explosionCamRef,
      elapsedSecRef,
      stolenCountRef,
      endReasonRef,
      toastRef,
      vehicleBannerRef,
      zoneBannerRef,
      lastSectorRef,
      nextPoliceSpawnIdRef,
      keysHeldRef,
      justPressedRef,
      gamepadIndexRef,
      gamepadEdgeTrackerRef,
      gamepadMenuRepeaterRef,
      gamepadStatusRef,
      prevDriveSurfaceRef,
      driveDistTraveledRef,
      lastSurfaceRumbleMsRef,
      crashRumbleUntilMsRef,
      activeInputDeviceRef,
      lastRumbleDeviceRef,
      forceHudSyncRef,
      showToast,
      syncBodyState,
      resetWorld,
      startGame,
      togglePause,
      handleCycleCamera,
      handleOpenMap,
      triggerQuickWeaponCycle,
      switchTopThrowable,
      inputControllerRef,
      actionsRef,
      onFrameRendered: (renderedCanvas) => {
        gameRecorderRef.current.captureFrame(renderedCanvas);
      },
    });
      if (cancelled) {
        engine.dispose();
        return;
      }
      setEngineError(null);
      engineRef.current = engine;
      if (selectedMapId === 'aburra') {
        const adapter = engine.getValleAdapter();
        minimapLiveRef.current.getValleTiles = adapter
          ? () => adapter.getLoadedNearAndMidTiles()
          : undefined;
        resetWorld('playing');
      } else {
        minimapLiveRef.current.getValleTiles = undefined;
      }
      if (selectedMapId !== 'aburra') {
        onLoadProgressRef.current?.(0.95, 'Iniciando partida…');
      }
      startGame(false);
      engine.start();
      if (selectedMapId === 'aburra') {
        const adapter = engine.getValleAdapter();
        if (adapter) {
          void adapter.whenReady().then(() => {
            if (cancelled) return;
            onLoadProgressRef.current?.(1, 'Listo');
            onEngineReadyRef.current?.();
          });
          return;
        }
      }
      onLoadProgressRef.current?.(1, 'Listo');
      onEngineReadyRef.current?.();
    } catch (err) {
      if (cancelled) return;
      phaseRef.current = 'title';
      hudStore.set((prev) => ({ ...prev, phase: 'title', endReason: null }));
      const msg = err instanceof Error ? err.message : String(err);
      setEngineError(msg || 'No se pudo inicializar WebGL en este navegador.');
      onEngineErrorRef.current?.(msg || 'No se pudo inicializar WebGL en este navegador.');
    }
    });

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      try {
        audioRef.current.silenceLoops();
      } catch {
        // Ignore audio teardown errors
      }
      try {
        radioPlayerRef.current.setPlaybackActive(false);
      } catch {
        // Ignore radio teardown errors
      }
      try {
        engine?.dispose();
      } catch {
        // Ignore WebGL/engine teardown errors during unmount
      } finally {
        engineRef.current = null;
      }
    };
  }, [selectedMapId, startGame]);

  useEffect(() => {
    engineRef.current?.setGraphicsSettings(graphicsSettings);
  }, [graphicsSettings]);


  const handleTriggerInteract = useCallback(() => {
    justPressedRef.current.interact = true;
  }, []);

  const handleZTargetDialogueChoice = useCallback((choice: ZTargetDialogueChoice) => {
    if (choice === 'good') {
      justPressedRef.current.dialogueGood = true;
    } else {
      justPressedRef.current.dialogueBad = true;
    }
  }, []);

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-[#0b0f14]">
      {/* Dedicated Three.js 3D WebGL Viewport */}
      <div className="absolute inset-0 w-full h-full cursor-grab active:cursor-grabbing">
        <canvas ref={canvasRef} data-testid="game-canvas" className="block w-full h-full" />
      </div>

      {engineError && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-[#0b0f14] p-6 text-[#f4f1ea]">
          <div className="max-w-md w-full rounded-sm border border-amber-400/40 bg-[#0f1621] p-6 text-center shadow-2xl">
            <h1 className="font-display text-2xl font-extrabold uppercase tracking-wide text-amber-300">
              Error al iniciar WebGL 3D
            </h1>
            <p className="mt-2 text-sm text-[#f4f1ea]/80">
              No se pudo iniciar la escena 3D en este navegador. Verifica que la aceleración gráfica esté disponible y vuelve a intentar.
            </p>
            <p className="mt-2 text-xs font-mono-num text-rose-300/90 break-words">
              {engineError}
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="px-4 py-2 rounded-sm bg-amber-500 hover:bg-amber-400 text-[#080c12] text-xs font-extrabold uppercase tracking-wider cursor-pointer"
              >
                Recargar juego
              </button>
              <button
                type="button"
                onClick={handleReturnToTitle}
                className="px-4 py-2 rounded-sm border border-white/20 hover:border-amber-400/70 bg-white/5 hover:bg-white/10 text-[#f4f1ea] text-xs font-extrabold uppercase tracking-wider cursor-pointer"
              >
                Menú principal
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Lightweight CSS radial depth-of-field background blur (active only while Z-targeting/conversing) */}
      <div
        ref={zTargetDofElRef}
        data-testid="z-target-dof-blur"
        data-dof-active="false"
        aria-hidden="true"
        className="fixed inset-0 z-[5] pointer-events-none transition-opacity duration-200"
        style={{
          display: 'none',
          opacity: 0,
          backdropFilter: 'none',
          maskImage:
            'radial-gradient(ellipse 36% 48% at 50% 46%, transparent 0%, transparent 40%, rgba(0,0,0,0.58) 74%, black 100%)',
          WebkitMaskImage:
            'radial-gradient(ellipse 36% 48% at 50% 46%, transparent 0%, transparent 40%, rgba(0,0,0,0.58) 74%, black 100%)',
          willChange: 'opacity',
        }}
      />

      {/* Pooled Breath-of-the-Wild style Floating Speech Bubbles (strict layer order: ambient 10 < NPC conv 30 < player 40 < QTE 50) */}
      <div className="fixed inset-0 z-10 pointer-events-none overflow-hidden">
        <div
          ref={playerBubbleElRef}
          data-testid="player-speech-bubble"
          data-bubble-phase="hidden"
          style={{
            display: 'none',
            position: 'absolute',
            left: 0,
            top: 0,
            zIndex: 40,
            willChange: 'transform, opacity',
          }}
        >
          <div
            ref={playerBubbleBoxRef}
            className="relative w-max min-w-[245px] max-w-[370px] rounded-2xl border px-5 py-3.5 shadow-2xl"
            style={{
              backgroundColor: 'rgba(13, 18, 25, 0.96)',
              borderColor: 'rgba(252, 211, 77, 0.55)',
              transformOrigin: '50% 0%',
              willChange: 'transform',
            }}
          >
            <div
              ref={playerBubbleTailRef}
              className="w-3.5 h-3.5 rotate-45 border-l border-t absolute -translate-x-1/2 -top-[8px]"
              style={{
                left: '50%',
                backgroundColor: 'rgba(13, 18, 25, 0.96)',
                borderColor: 'rgba(252, 211, 77, 0.55)',
              }}
            />
            <span
              ref={playerBubbleTagRef}
              className="block text-[12px] font-extrabold uppercase tracking-wider leading-none mb-1.5 text-amber-200"
            />
            <span className="relative block text-[17px] font-semibold text-[#f8fafc] leading-snug">
              <span
                ref={playerBubbleSizerRef}
                aria-hidden="true"
                className="invisible block whitespace-normal select-none"
              />
              <span className="absolute inset-0 block whitespace-normal">
                <span ref={playerBubbleTextRef} />
                <span
                  ref={playerBubbleCaretRef}
                  aria-hidden="true"
                  className="dialogue-typewriter-caret inline-block w-[2px] h-[1.05em] ml-[1px] align-[-0.14em] rounded-[1px]"
                  style={{ display: 'none', backgroundColor: '#fde68a' }}
                />
              </span>
            </span>
          </div>
        </div>
        {[0, 1, 2, 3].map((idx) => (
          <div
            key={idx}
            data-testid={`npc-speech-bubble-${idx}`}
            data-bubble-phase="hidden"
            data-dialogue-typewriter="false"
            ref={(el) => {
              speechBubbleRefs.current[idx] = el;
            }}
            style={{
              display: 'none',
              position: 'absolute',
              left: 0,
              top: 0,
              zIndex: 10,
              willChange: 'transform, opacity',
            }}
          >
            <div
              ref={(el) => {
                speechBoxRefs.current[idx] = el;
              }}
              className="relative w-max min-w-[110px] max-w-[190px] rounded-xl border border-amber-300/35 px-2.5 py-1.5 shadow-md"
              style={{
                backgroundColor: 'rgba(13, 18, 25, 0.80)',
                transformOrigin: '50% 100%',
                willChange: 'transform',
              }}
            >
              <span
                ref={(el) => {
                  speechRoleRefs.current[idx] = el;
                }}
                className="block text-[9px] font-bold uppercase tracking-wider text-amber-400/80 leading-none mb-0.5"
              />
              <span
                ref={(el) => {
                  speechMsgWrapRefs.current[idx] = el;
                }}
                className="relative block text-[11px] font-medium text-[#e2e8f0] leading-tight"
              >
                <span
                  ref={(el) => {
                    speechSizerRefs.current[idx] = el;
                  }}
                  aria-hidden="true"
                  className="invisible block whitespace-normal select-none"
                />
                <span className="absolute inset-0 block whitespace-normal">
                  <span
                    ref={(el) => {
                      speechTextRefs.current[idx] = el;
                    }}
                  />
                  <span
                    ref={(el) => {
                      speechCaretRefs.current[idx] = el;
                    }}
                    aria-hidden="true"
                    className="dialogue-typewriter-caret inline-block w-[2px] h-[1.05em] ml-[1px] align-[-0.14em] rounded-[1px]"
                    style={{ display: 'none', backgroundColor: '#fbbf24' }}
                  />
                </span>
              </span>
              <div
                ref={(el) => {
                  speechTailRefs.current[idx] = el;
                }}
                className="w-2 h-2 rotate-45 border-r border-b border-amber-300/35 absolute left-1/2 -translate-x-1/2 -bottom-[5px]"
                style={{ backgroundColor: 'rgba(13, 18, 25, 0.80)' }}
              />
            </div>
          </div>
        ))}

        {/* Floating Arrest Struggle QTE Marker anchored above the arresting officer */}
        <div
          ref={arrestQteElRef}
          data-testid="arrest-qte-marker"
          data-qte-device="mouse"
          style={{
            display: 'none',
            position: 'absolute',
            left: 0,
            top: 0,
            zIndex: 50,
            willChange: 'transform',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '4px',
          }}
        >
          <div
            className="relative flex items-center justify-center w-[68px] h-[68px] rounded-full shadow-2xl"
            style={{ backgroundColor: 'rgba(13, 18, 25, 0.95)' }}
          >
            <svg viewBox="0 0 64 64" className="absolute inset-0 w-full h-full -rotate-90">
              {/* Outer countdown track */}
              <circle cx="32" cy="32" r="28" fill="none" stroke="rgba(239,68,68,0.22)" strokeWidth="3" />
              <circle
                ref={arrestQteTimeRingRef}
                cx="32"
                cy="32"
                r="28"
                fill="none"
                stroke="#ef4444"
                strokeWidth="3"
                strokeDasharray="175.9"
                strokeDashoffset="0"
                strokeLinecap="round"
              />
              {/* Inner mash progress ring */}
              <circle cx="32" cy="32" r="24" fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth="5" />
              <circle
                ref={arrestQteRingRef}
                cx="32"
                cy="32"
                r="24"
                fill="none"
                stroke="#f59e0b"
                strokeWidth="5"
                strokeDasharray="150.8"
                strokeDashoffset="150.8"
                strokeLinecap="round"
              />
            </svg>

            {/* PlayStation Square face button */}
            <span
              ref={(el) => { arrestQteIconRefs.current.ps_square = el; }}
              style={{ display: 'none' }}
              className="items-center justify-center w-9 h-9 rounded-full bg-zinc-900 border border-pink-400/80 shadow-inner"
              aria-hidden="true"
            >
              <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none">
                <rect x="5" y="5" width="14" height="14" rx="1.5" stroke="#f472b6" strokeWidth="2.8" />
              </svg>
            </span>

            {/* Xbox X face button */}
            <span
              ref={(el) => { arrestQteIconRefs.current.xbox_x = el; }}
              style={{ display: 'none' }}
              className="items-center justify-center w-9 h-9 rounded-full bg-zinc-900 border border-sky-400/80 shadow-inner"
              aria-hidden="true"
            >
              <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none">
                <path d="M6.5 6.5L17.5 17.5M17.5 6.5L6.5 17.5" stroke="#38bdf8" strokeWidth="3.2" strokeLinecap="round" />
              </svg>
            </span>

            {/* Nintendo Switch Pro Y face button */}
            <span
              ref={(el) => { arrestQteIconRefs.current.switch_y = el; }}
              style={{ display: 'none' }}
              className="items-center justify-center w-9 h-9 rounded-full bg-zinc-900 border border-yellow-300/80 shadow-inner"
              aria-hidden="true"
            >
              <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none">
                <path d="M6.5 6.2L12 12.6L17.5 6.2M12 12.6V18.2" stroke="#facc15" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>

            {/* Generic gamepad button 3 */}
            <span
              ref={(el) => { arrestQteIconRefs.current.generic_x = el; }}
              style={{ display: 'none' }}
              className="items-center justify-center w-9 h-9 rounded-full bg-zinc-900 border border-slate-300/80 shadow-inner"
              aria-hidden="true"
            >
              <span className="text-[13px] font-black text-slate-100 leading-none select-none">X</span>
            </span>

            {/* Mouse Left-Click icon */}
            <span
              ref={(el) => { arrestQteIconRefs.current.mouse_left = el; }}
              style={{ display: 'flex' }}
              className="items-center justify-center w-9 h-9"
              aria-hidden="true"
            >
              <svg viewBox="0 0 28 32" className="w-6 h-7" fill="none">
                <rect x="4" y="2" width="20" height="28" rx="10" fill="#18181b" stroke="#e4e4e7" strokeWidth="1.8" />
                {/* Highlighted LEFT mouse button quadrant */}
                <path d="M14 2.9V14H4.9V12C4.9 6.97 8.97 2.9 14 2.9Z" fill="#f59e0b" />
                <line x1="14" y1="2.5" x2="14" y2="14" stroke="#18181b" strokeWidth="1.6" />
                <line x1="4.5" y1="14" x2="23.5" y2="14" stroke="#e4e4e7" strokeWidth="1.4" />
                <rect x="12.4" y="6.8" width="3.2" height="5.2" rx="1.6" fill="#09090b" stroke="#f4f4f5" strokeWidth="0.9" />
              </svg>
            </span>

            {/* Keyboard X keycap icon */}
            <span
              ref={(el) => { arrestQteIconRefs.current.keyboard_x = el; }}
              style={{ display: 'none' }}
              className="items-center justify-center w-9 h-9"
              aria-hidden="true"
            >
              <svg viewBox="0 0 32 32" className="w-8 h-8" fill="none">
                <rect x="2" y="3" width="28" height="26" rx="5.5" fill="#27272a" stroke="#f59e0b" strokeWidth="2" />
                <rect x="4" y="4.5" width="24" height="20" rx="3.8" fill="#18181b" stroke="#52525b" strokeWidth="1" />
                <text x="16" y="19.5" textAnchor="middle" fill="#fef3c7" fontSize="14" fontWeight="900" fontFamily="system-ui, sans-serif">X</text>
              </svg>
            </span>

            {/* Hidden screen-reader glyph synced with prompt */}
            <span ref={arrestQteKeyRef} className="sr-only">
              CLIC
            </span>
          </div>
          <div
            className="px-2.5 py-0.5 rounded-md border border-amber-400/70 text-[10px] font-extrabold uppercase tracking-wider text-amber-200 shadow-lg flex items-center gap-1.5"
            style={{ backgroundColor: 'rgba(13, 18, 25, 0.94)' }}
          >
            <span ref={arrestQteLabelRef}>¡SUÉLTATE! · CLIC IZQ</span>
            <span ref={arrestQteTimeRef} className="text-red-400 tabular-nums">
              3.6s
            </span>
          </div>
        </div>
      </div>



      <>
        {hudPhase !== 'title' && (
          <GameHud
            minimapLiveRef={minimapLiveRef}
            showFpsCounter={graphicsSettings.showFpsCounter}
            fpsReadout={perfTelemetry.fps}
            shiftFpsRight={devMenuOpen}
            displaySettings={displaySettings}
            pcBindings={pcControls.bindings}
            gpBindings={gamepadControls.bindings}
            onOpenMap={handleOpenMap}
            onClearWaypoint={handleClearWaypoint}
            onTriggerInteract={handleTriggerInteract}
            onZTargetDialogueChoice={handleZTargetDialogueChoice}
            onTogglePause={togglePause}
          />
        )}

        {weaponWheelUi.open && (
          <WeaponWheel
            open={weaponWheelUi.open}
            selectedWeapon={weaponWheelUi.selected}
            topSlotWeapon={weaponWheelUi.topSlotWeapon}
            pointerDx={weaponWheelUi.dx}
            pointerDy={weaponWheelUi.dy}
            pistolAmmo={weaponWheelUi.ammo}
            pistolMagSize={weaponWheelUi.magSize}
            molotovAmmo={weaponWheelUi.molotovAmmo}
            molotovMaxAmmo={weaponWheelUi.molotovMaxAmmo}
            grenadeAmmo={weaponWheelUi.grenadeAmmo}
            grenadeMaxAmmo={weaponWheelUi.grenadeMaxAmmo}
            gamepadConnected={hudGamepadConnected}
            gamepadProfile={hudGamepadProfile}
            pcWheelKeyLabel={formatPcBindingLabel(pcControls.bindings.weaponWheel)}
            gpWheelLabel={getGamepadInputLabel(
              gamepadControls.bindings.weaponWheel,
              hudGamepadProfile ?? 'xbox'
            )}
            onStepTopSlot={switchTopThrowable}
          />
        )}

        {radioWheelUi.open && (
          <RadioWheel
            open={radioWheelUi.open}
            selectedStationId={radioWheelUi.selectedStationId}
            pointerDx={radioWheelUi.dx}
            pointerDy={radioWheelUi.dy}
            stations={radioWheelUi.stations}
            gamepadConnected={hudGamepadConnected}
            pcRadioKeyLabel={formatPcBindingLabel(pcControls.bindings.radio)}
          />
        )}

        <Suspense fallback={null}>
          {mapModalOpen && (
            <MapPickerModal
              open={mapModalOpen}
              mapId={selectedMapId}
              mode={mapModalMode}
              playerPos={{ lat: playerRef.current.lat, lng: playerRef.current.lng }}
              playerHeading={playerRef.current.heading}
              vehicles={vehiclesRef.current}
              places={placesUi}
              activeWaypoint={customWaypointUi}
              wantedLevel={playerRef.current.wantedLevel}
              wantedState={playerRef.current.wantedState}
              crimeArea={
                playerRef.current.wantedLevel > 0 &&
                playerRef.current.crimeLat !== null &&
                playerRef.current.crimeLng !== null &&
                playerRef.current.crimeRadiusM > 0
                  ? {
                      lat: playerRef.current.crimeLat,
                      lng: playerRef.current.crimeLng,
                      radiusM: playerRef.current.crimeRadiusM,
                    }
                  : null
              }
              gamepadConnected={hudGamepadConnected}
              gamepadProfile={hudGamepadProfile}
              onClose={() => {
                setMapModalOpen(false);
                setMapModalMode('gps');
              }}
              onSelectDestination={handleSelectCustomDestination}
              onClearDestination={handleClearWaypoint}
              onTeleportDestination={handleDevTeleportPoint}
            />
          )}
        </Suspense>

        {(hudPhase === 'paused' || hudPhase === 'gameover') && (
          <StatusModal
            isFullscreen={isFullscreen}
            onResume={togglePause}
            onOpenMap={handleOpenMap}
            onOpenSettings={handleOpenSettings}
            onToggleFullscreen={handleToggleFullscreen}
            onRestart={() => resetWorld('playing')}
            onReturnTitle={handleReturnToTitle}
          />
        )}

        {settingsModalOpen && (
          <ModalErrorBoundary
            title="Error en opciones del juego"
            onClose={handleCloseSettings}
          >
            <GraphicsSettingsModal
              open={settingsModalOpen}
              settings={graphicsSettings}
              displaySettings={displaySettings}
              audioSettings={audioSettings}
              pcControls={pcControls}
              gamepadControls={gamepadControls}
              isFullscreen={isFullscreen}
              telemetry={perfTelemetry}
              gamepadConnected={hudGamepadConnected}
              gamepadProfile={hudGamepadProfile}
              onChange={handleChangeGraphicsSettings}
              onChangeDisplay={handleChangeDisplaySettings}
              onChangeAudio={handleChangeAudioSettings}
              onChangePcControls={handleChangePcControls}
              onChangeGamepadControls={handleChangeGamepadControls}
              onTestAudio={() => {
                audioRef.current.unlock();
                audioRef.current.playUiClick();
              }}
              onCapturingChange={(capturing) => {
                settingsCapturingRef.current = capturing;
              }}
              onToggleFullscreen={handleToggleFullscreen}
              onResetDefault={handleResetOptionsTab}
              onClose={handleCloseSettings}
            />
          </ModalErrorBoundary>
        )}

        {/* Compact non-intrusive gamepad hold indicator for 0.5s LB+RB+B+Y combo */}
        <div
          ref={devComboBoxRef}
          data-testid="dev-combo-indicator"
          aria-hidden="true"
          className="fixed top-3 left-3 z-[60] w-44 rounded border border-amber-400/50 px-2.5 py-1.5 shadow-lg pointer-events-none select-none transition-opacity duration-100"
          style={{ backgroundColor: 'rgba(11, 15, 22, 0.90)', opacity: 0 }}
        >
          <div className="flex items-center justify-between gap-2 text-[10px] font-mono-num font-bold text-amber-200 leading-none">
            <span ref={devComboLabelRef}>LB+RB+B+Y</span>
            <span className="text-[#f4f1ea]/65">DEV</span>
          </div>
          <div className="mt-1.5 h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
            <div
              ref={devComboBarRef}
              className="h-full bg-amber-400 rounded-full"
              style={{ width: '0%' }}
            />
          </div>
        </div>

        <Suspense fallback={null}>
          {devMenuOpen && (
            <DeveloperMenuModal
              open={devMenuOpen}
              state={devMenuState}
              gamepadConnected={hudGamepadConnected}
              gamepadProfile={hudGamepadProfile}
              onClose={() => setDevMenuOpen(false)}
              onSpawnVehicle={handleDevSpawnVehicle}
              onRepairVehicle={handleDevRepairVehicle}
              onClearExtraVehicles={handleDevClearExtraVehicles}
              onSetWeather={handleDevSetWeather}
              onSetWeatherTransitionMode={handleDevSetWeatherTransitionMode}
              onSetSolarHours={handleDevSetSolarHours}
              onToggleHeadlights={handleDevToggleHeadlights}
              onSpawnNpcs={handleDevSpawnNpcs}
              onClearExtraNpcs={handleDevClearExtraNpcs}
              onToggleNoclip={handleDevToggleNoclip}
              onSetNoclipSpeed={handleDevSetNoclipSpeed}
              onToggleGodMode={handleDevToggleGodMode}
              onHealFull={handleDevHealFull}
              onAddCash={handleDevAddCash}
              onGiveAmmo={handleDevGiveAmmo}
              onSetWantedLevel={handleDevSetWantedLevel}
              onTeleport={handleDevTeleport}
              onTeleportRandomRamp={handleDevTeleportRandomRamp}
              onRegenerateRamps={handleDevRegenerateRamps}
              isValleMap={selectedMapId === 'aburra'}
              regionTeleports={regionTeleportsUi}
              onTeleportRegion={handleDevTeleportRegion}
              onOpenTeleportMap={handleOpenDevTeleportMap}
              streamingOverlayOpen={streamingOverlayOpen}
              onToggleStreamingOverlay={() => setStreamingOverlayOpen((prev) => !prev)}
              showJunctions={showJunctions}
              onToggleShowJunctions={handleDevToggleShowJunctions}
              showNursery={showNursery}
              onToggleShowNursery={handleDevToggleShowNursery}
              showTreeLodColors={showTreeLodColors}
              onToggleShowTreeLodColors={handleDevToggleTreeLodColors}
              showRoadInspector={showRoadInspector}
              onToggleRoadInspector={handleDevToggleRoadInspector}
              showInvariantColors={showInvariantColors}
              onToggleInvariantColors={handleDevToggleInvariantColors}
              useDtm={useDtm}
              hasDtmAvailable={engineRef.current?.getValleAdapter()?.hasDtmAvailable() ?? false}
              onToggleUseDtm={handleDevToggleUseDtm}
              roadMode={roadMode}
              onToggleRoadMode={handleDevToggleRoadMode}
              experimentalRoads={experimentalRoads}
              onToggleExperimentalRoads={handleDevToggleExperimentalRoads}
              onOpenLabMode={handleOpenLabMode}
              onClearTreeCache={handleDevClearTreeCache}
              onClearGeometryCache={handleDevClearGeometryCache}
              vibrationEnabled={gamepadControls.vibration}
              onToggleVibration={handleDevToggleVibration}
              isRecording={isRecording}
              recordingElapsedSec={recordingElapsedSec}
              onToggleRecording={handleDevToggleRecording}
              onTakeScreenshot={handleDevTakeScreenshot}
            />
          )}
        </Suspense>

        {isRecording && (
          <button
            type="button"
            data-testid="recording-indicator"
            onClick={handleDevToggleRecording}
            className="fixed top-3 right-3 z-[55] flex items-center gap-1.5 px-2.5 py-1 rounded border border-rose-400/75 text-[11px] font-mono-num font-bold text-rose-100 shadow-lg cursor-pointer hover:bg-rose-950/90 transition-colors"
            style={{ backgroundColor: 'rgba(24, 9, 14, 0.9)' }}
            title="Detener grabación y guardar vídeo 720p"
          >
            <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse" />
            <span>REC {formatRecordingDuration(recordingElapsedSec)} · 720p</span>
          </button>
        )}

        {streamingOverlayOpen && (
          <div
            data-testid="streaming-overlay"
            className="fixed top-3 left-3 z-[55] rounded border border-amber-400/50 px-3 py-2 text-[11px] font-mono-num text-[#f4f1ea] shadow-xl pointer-events-none select-none min-w-[230px]"
            style={{ backgroundColor: 'rgba(8, 12, 18, 0.88)' }}
          >
            <div className="flex items-center justify-between gap-3 border-b border-white/10 pb-1 mb-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-amber-300">
                {selectedMapId === 'aburra' ? 'Streaming Valle' : 'Rendimiento'}
              </span>
              <span className="font-bold text-emerald-300">{Math.round(perfTelemetry.fps)} FPS</span>
            </div>
            <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-[10px]">
              <span className="text-[#f4f1ea]/65">Draw calls</span>
              <span className="text-right font-semibold">{perfTelemetry.drawCalls}</span>
              <span className="text-[#f4f1ea]/65">Tiles (C / M / L)</span>
              <span className="text-right font-semibold">
                {streamingTelemetry
                  ? `${streamingTelemetry.nearTiles} / ${streamingTelemetry.midTiles} / ${streamingTelemetry.farSupertiles}`
                  : `${perfTelemetry.visibleChunks} / ${perfTelemetry.totalChunks}`}
              </span>
              <span className="text-[#f4f1ea]/65">Streaming ms/f</span>
              <span className="text-right font-semibold">
                {streamingTelemetry ? streamingTelemetry.streamingMsPerFrame.toFixed(2) : '0.00'}
              </span>
              <span className="text-[#f4f1ea]/65">Caché tiles</span>
              <span className="text-right font-semibold">
                {streamingTelemetry
                  ? `${(streamingTelemetry.cacheBytes / (1024 * 1024)).toFixed(1)} MB (${streamingTelemetry.cachedTiles})`
                  : '—'}
              </span>
              <span className="text-[#f4f1ea]/65">Memoria JS</span>
              <span className="text-right font-semibold">
                {streamingTelemetry?.jsHeapMb != null
                  ? `${streamingTelemetry.jsHeapMb.toFixed(0)} MB`
                  : 'N/D'}
              </span>
              {streamingTelemetry?.treeStats && (
                <>
                  <span className="text-[#f4f1ea]/65">Árboles (L0/L1/L2)</span>
                  <span className="text-right font-semibold">
                    {`${streamingTelemetry.treeStats.lod0Count}/${streamingTelemetry.treeStats.lod1Count}/${streamingTelemetry.treeStats.lod2Count}`}
                  </span>
                  <span className="text-[#f4f1ea]/65">Clasif/s · KB/s</span>
                  <span className="text-right font-semibold">
                    {`${streamingTelemetry.treeStats.classifiesPerSec.toFixed(1)} · ${streamingTelemetry.treeStats.uploadKbPerSec.toFixed(1)} KB/s`}
                  </span>
                  <span className="text-[#f4f1ea]/65">Árboles DC / CPU</span>
                  <span className="text-right font-semibold">
                    {`${streamingTelemetry.treeStats.drawCalls}/${streamingTelemetry.treeStats.maxDrawCalls} · ${streamingTelemetry.treeStats.lastClassifyMs.toFixed(2)} ms`}
                  </span>
                  <span className="text-[#f4f1ea]/65">Impostor VRAM / Sh1</span>
                  <span className="text-right font-semibold">
                    {`${streamingTelemetry.treeStats.impostorVramMb.toFixed(1)} MB · ${streamingTelemetry.treeStats.lod1ShadowCount}`}
                  </span>
                </>
              )}
              {streamingTelemetry?.startupMetrics && (
                <>
                  <span className="col-span-2 border-t border-white/10 mt-1 pt-1 text-[9px] font-bold uppercase tracking-wider text-cyan-300">
                    Último arranque
                  </span>
                  <span className="text-[#f4f1ea]/65">Manifest / Graph</span>
                  <span className="text-right font-semibold">
                    {`${Math.round(streamingTelemetry.startupMetrics.manifestMs)} / ${Math.round(streamingTelemetry.startupMetrics.graphMs)} ms`}
                  </span>
                  <span className="text-[#f4f1ea]/65">Descargas / Árboles</span>
                  <span className="text-right font-semibold">
                    {`${Math.round(streamingTelemetry.startupMetrics.downloadsMs)} / ${Math.round(streamingTelemetry.startupMetrics.treesMs)} ms`}
                  </span>
                  <span className="text-[#f4f1ea]/65">Geo workers / Subida</span>
                  <span className="text-right font-semibold">
                    {`${Math.round(streamingTelemetry.startupMetrics.geometryWorkerMs)} / ${Math.round(streamingTelemetry.startupMetrics.meshUploadMs)} ms`}
                  </span>
                  <span className="text-[#f4f1ea]/65">Shaders / Total</span>
                  <span className="text-right font-semibold">
                    {`${Math.round(streamingTelemetry.startupMetrics.shadersMs)} / ${Math.round(streamingTelemetry.startupMetrics.totalMs)} ms`}
                  </span>
                  <span className="text-[#f4f1ea]/65">Caché árboles / geo</span>
                  <span className="text-right font-semibold">
                    {`${streamingTelemetry.startupMetrics.treeCacheHit ? 'Sí' : 'No'} · ${streamingTelemetry.startupMetrics.geometryCacheHits}/${streamingTelemetry.startupMetrics.geometryCacheMisses}`}
                  </span>
                  <span className="text-[#f4f1ea]/65">Tamaño medio caché</span>
                  <span className="text-right font-semibold">
                    {streamingTelemetry.startupMetrics.cachedBundleCount > 0
                      ? `${streamingTelemetry.startupMetrics.avgCachedBundleMb.toFixed(2)} MB (${streamingTelemetry.startupMetrics.cachedBundleCount})`
                      : '—'}
                  </span>
                  <span className="text-[#f4f1ea]/65">Máx frame zona nueva</span>
                  <span className="text-right font-semibold">
                    {`${streamingTelemetry.startupMetrics.maxZoneEntryFrameMs.toFixed(1)} ms`}
                  </span>
                  {streamingTelemetry.startupMetrics.zoneTimings &&
                    streamingTelemetry.startupMetrics.zoneTimings.sampleCount > 0 && (
                      <>
                        <span className="col-span-2 mt-1 border-t border-white/10 pt-1 text-[9px] font-bold uppercase tracking-wider text-emerald-300">
                          {`Zonas (últimas ${streamingTelemetry.startupMetrics.zoneTimings.sampleCount}) · Med / P95`}
                        </span>
                        <span className="text-[#f4f1ea]/65">Fila</span>
                        <span className="text-right font-semibold">
                          {`${Math.round(streamingTelemetry.startupMetrics.zoneTimings.medianQueueWaitMs)} / ${Math.round(streamingTelemetry.startupMetrics.zoneTimings.p95QueueWaitMs)} ms`}
                        </span>
                        <span className="text-[#f4f1ea]/65">Worker</span>
                        <span className="text-right font-semibold">
                          {`${Math.round(streamingTelemetry.startupMetrics.zoneTimings.medianWorkerBuildMs)} / ${Math.round(streamingTelemetry.startupMetrics.zoneTimings.p95WorkerBuildMs)} ms`}
                        </span>
                        <span className="text-[#f4f1ea]/65">Puentes extra</span>
                        <span className="text-right font-semibold">
                          {`${Math.round(streamingTelemetry.startupMetrics.zoneTimings.medianBridgeExtraLoadMs)} / ${Math.round(streamingTelemetry.startupMetrics.zoneTimings.p95BridgeExtraLoadMs)} ms`}
                        </span>
                        <span className="col-span-2 text-[9px] text-[#f4f1ea]/55 pt-0.5">
                          Recientes (fila / worker / puentes)
                        </span>
                        {streamingTelemetry.startupMetrics.zoneTimings.recent
                          .slice(-5)
                          .reverse()
                          .map((zt) => (
                            <React.Fragment key={`${zt.key}-${zt.finishedAtMs}`}>
                              <span className="text-[#f4f1ea]/75">{`${zt.key} (${zt.ring})`}</span>
                              <span className="text-right font-semibold text-[#f4f1ea]/90">
                                {`${Math.round(zt.queueWaitMs)} / ${Math.round(zt.workerBuildMs)} / ${Math.round(zt.bridgeExtraLoadMs)} ms`}
                              </span>
                            </React.Fragment>
                          ))}
                      </>
                    )}
                  {streamingTelemetry.startupMetrics.workerRelaunchCount > 0 && (
                    <>
                      <span className="text-rose-300/85">Relanzamientos worker</span>
                      <span className="text-right font-semibold text-rose-300">
                        {streamingTelemetry.startupMetrics.workerRelaunchCount}
                      </span>
                    </>
                  )}
                  {streamingTelemetry.startupMetrics.stuckTileEvents.length > 0 && (
                    <>
                      <span className="col-span-2 mt-1 border-t border-amber-400/30 pt-1 text-[9px] font-bold uppercase tracking-wider text-amber-300">
                        Zonas lentas (&gt;3 s, sin cancelar)
                      </span>
                      {streamingTelemetry.startupMetrics.stuckTileEvents.slice(-3).map((ev) => (
                        <React.Fragment key={ev.key}>
                          <span className="text-amber-200/80">
                            {`${ev.key} (${ev.restarted ? 'relanzado' : ev.stage})`}
                          </span>
                          <span className="text-right font-semibold text-amber-200">
                            {`${ev.ms} ms`}
                          </span>
                        </React.Fragment>
                      ))}
                    </>
                  )}
                </>
              )}
            </div>
          </div>
        )}

        {showNursery && selectedMapId === 'aburra' && (() => {
          const info = engineRef.current?.getValleAdapter()?.getTreeNurseryInfo() ?? [];
          if (info.length === 0) return null;
          return (
            <div
              data-testid="nursery-panel"
              className="fixed bottom-3 left-3 z-[55] rounded border border-lime-400/50 px-3 py-2 text-[10px] font-mono-num text-[#f4f1ea] shadow-xl pointer-events-none select-none max-h-[260px] overflow-hidden"
              style={{ backgroundColor: 'rgba(8, 14, 10, 0.90)' }}
            >
              <div className="font-bold uppercase tracking-wider text-lime-300 border-b border-white/10 pb-1 mb-1">
                Vivero · Triángulos (LOD0 / LOD1 / LOD2)
              </div>
              <div className="grid grid-cols-4 gap-x-3 gap-y-0.5 leading-tight">
                {info.filter((m) => m.variantIndex === 0).map((m) => (
                  <React.Fragment key={m.modelIndex}>
                    <span className="text-[#f4f1ea]/85 truncate col-span-2">{m.displayName}</span>
                    <span className="text-right col-span-2 text-lime-200">
                      {`${m.lod0Tris} / ${m.lod1Tris} / ${m.lod2Tris}`}
                    </span>
                  </React.Fragment>
                ))}
              </div>
            </div>
          );
        })()}
        {showRoadInspector && selectedMapId === 'aburra' && (
          <div
            data-testid="road-inspector-panel"
            className="fixed bottom-3 right-3 z-[55] rounded border border-sky-400/55 px-3 py-2 text-[10px] font-mono-num text-[#f4f1ea] shadow-xl pointer-events-none select-none min-w-[240px]"
            style={{ backgroundColor: 'rgba(8, 12, 20, 0.92)' }}
          >
            <div className="font-bold uppercase tracking-wider text-sky-300 border-b border-white/10 pb-1 mb-1">
              Inspector vial
            </div>
            {roadInspectorHit ? (
              <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 leading-tight">
                <span className="text-[#f4f1ea]/65">Pieza</span>
                <span className="text-right font-semibold">{roadInspectorHit.pieceType}</span>
                <span className="text-[#f4f1ea]/65">ID</span>
                <span className="text-right font-semibold truncate">{roadInspectorHit.id}</span>
                <span className="text-[#f4f1ea]/65">Tile (x, z)</span>
                <span className="text-right font-semibold">
                  {`${roadInspectorHit.tileKey} (${roadInspectorHit.localX.toFixed(1)}, ${roadInspectorHit.localZ.toFixed(1)})`}
                </span>
                <span className="text-[#f4f1ea]/65">Clase / Capa</span>
                <span className="text-right font-semibold">
                  {`${roadInspectorHit.roadClass ?? '—'} / ${roadInspectorHit.layer ?? '—'}`}
                </span>
                <span className="text-[#f4f1ea]/65">Superficie Y</span>
                <span className="text-right font-semibold">{`${roadInspectorHit.surfaceY.toFixed(2)} m`}</span>
                <span className="text-[#f4f1ea]/65">Terreno crudo</span>
                <span className="text-right font-semibold">{`${roadInspectorHit.rawTerrainY.toFixed(2)} m`}</span>
                <span className="text-[#f4f1ea]/65">Terreno nivelado</span>
                <span className="text-right font-semibold">{`${roadInspectorHit.gradedTerrainY.toFixed(2)} m`}</span>
                <span className="text-[#f4f1ea]/65">DTM</span>
                <span className="text-right text-amber-200/80">
                  {roadInspectorHit.dtmY !== null ? `${roadInspectorHit.dtmY.toFixed(2)} m` : 'Fase 1'}
                </span>
                {roadInspectorHit.bridgeGroupKey && (
                  <>
                    <span className="text-[#f4f1ea]/65">Grupo puente</span>
                    <span className="text-right font-semibold text-sky-200 truncate">
                      {roadInspectorHit.bridgeGroupKey}
                    </span>
                    <span className="text-[#f4f1ea]/65">Capa puente</span>
                    <span className="text-right font-semibold">{roadInspectorHit.bridgeLayer ?? 0}</span>
                    <span className="text-[#f4f1ea]/65">Gálibo mín.</span>
                    <span className="text-right font-semibold">
                      {roadInspectorHit.bridgeMinClearanceM !== null && roadInspectorHit.bridgeMinClearanceM !== undefined
                        ? `${roadInspectorHit.bridgeMinClearanceM.toFixed(2)} m`
                        : 'sin obstáculo'}
                    </span>
                    <span className="text-[#f4f1ea]/65">Pend. máx. rampa</span>
                    <span className="text-right font-semibold">
                      {`${(roadInspectorHit.bridgeMaxRampSlopePct ?? 0).toFixed(1)}%`}
                    </span>
                    <span className="text-[#f4f1ea]/65">Imposible</span>
                    <span className={`text-right font-semibold ${roadInspectorHit.bridgeImpossible ? 'text-rose-300' : 'text-emerald-300'}`}>
                      {roadInspectorHit.bridgeImpossible ? 'SÍ' : 'No'}
                    </span>
                    {roadInspectorHit.bridgeImpossible && roadInspectorHit.bridgeImpossibleCause && (
                      <>
                        <span className="text-[#f4f1ea]/65">Causa</span>
                        <span className="text-right text-rose-200/90 leading-tight break-words">
                          {roadInspectorHit.bridgeImpossibleCause}
                        </span>
                      </>
                    )}
                  </>
                )}
              </div>
            ) : (
              <div className="text-[#f4f1ea]/60">Apunta sobre una vía, cruce, andén o terreno…</div>
            )}
          </div>
        )}

        {showInvariantColors && selectedMapId === 'aburra' && (
          <div
            data-testid="invariant-legend-panel"
            className="fixed top-3 right-3 z-[55] rounded border border-fuchsia-400/55 px-3 py-2 text-[10px] font-mono-num text-[#f4f1ea] shadow-xl pointer-events-none select-none min-w-[200px]"
            style={{ backgroundColor: 'rgba(14, 8, 20, 0.92)' }}
          >
            <div className="font-bold uppercase tracking-wider text-fuchsia-300 border-b border-white/10 pb-1 mb-1">
              {`Invariantes · ${invariantSummary.tileKey ?? 'cargando…'}`}
            </div>
            {Object.keys(invariantSummary.counts).length === 0 ? (
              <div className="text-emerald-300">Sin violaciones en este tile</div>
            ) : (
              <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 leading-tight">
                {(Object.entries(invariantSummary.counts) as Array<[InvariantId, number]>).map(([id, cnt]) => {
                  const [r, g, b] = INVARIANT_COLORS[id];
                  const css = `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`;
                  return (
                    <React.Fragment key={id}>
                      <span className="flex items-center gap-1.5">
                        <span className="inline-block w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: css }} />
                        <span>{id}</span>
                      </span>
                      <span className="text-right font-semibold">{cnt}</span>
                    </React.Fragment>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {labModeOpen && labControllerRef.current && labUiSnapshot && (
          <LabModeOverlay
            controller={labControllerRef.current}
            snapshot={labUiSnapshot}
            manifest={engineRef.current?.getValleAdapter()?.streamer.getManifest() ?? null}
            onExit={handleExitLabMode}
          />
        )}
      </>
    </div>
  );
};
