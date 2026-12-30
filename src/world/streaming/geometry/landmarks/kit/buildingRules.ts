/**
 * Building & Residential Element Placement Rules
 *
 * Machine-readable specification documenting WHERE every architectural element
 * (doors, windows, balconies, awnings, roofs, eaves, plinths, downspouts, meters,
 * shutters, parapets, finials, etc.) typically goes on Valle de Aburrá buildings and houses,
 * driven by REAL `TileBuilding` metadata (OSM + Google Open Buildings v3 + Google 2.5D).
 *
 * IMPORTANT: Pure data + pure helper function ONLY. NOT wired into live tile builders yet.
 * A future map-fill / procedural-detail algorithm will consume these rules.
 */

import type { WallMaterialStyleKey } from './materials';

export type BuildingArchetypeId =
  | 'casa_colonial_1_2'
  | 'casa_ladrillo_barrial'
  | 'comercio_mixto_2_4'
  | 'edificio_residencial_alto'
  | 'torre_corporativa_moderna'
  | 'iglesia_patrimonial'
  | 'bodega_industrial'
  | 'hospital_equipamiento'
  | 'quiosco_anexo_bajo';

export type BuildingFloorBand = 'ground' | 'second' | 'upper' | 'top' | 'roof' | 'full_height';

export type BuildingFaceRole =
  | 'street_front'     // Fachada principal mirando a la vía vehicular más cercana
  | 'secondary_street' // Fachada en esquina o calle secundaria
  | 'rear'             // Fachada trasera hacia patio o interior de manzana
  | 'party_wall'       // Medianero pegado a otro polígono vecino (sin ventanas ni balcones)
  | 'corner_bay';      // Esquina urbana (ideal para nomenclatura, bajante, acceso principal o chaflán)

export interface BuildingMetadataInput {
  /** `TileBuilding.styleCode`: 0 brick, 1 colonial, 2 modern, 3 church, 4 industrial, 5 hospital. */
  styleCode: number;
  floors: number;
  /** Height in decimeters (Google 2.5D when `heightSource === '2.5d'`, otherwise OSM/default). */
  heightDm: number;
  osmHeightDm?: number;
  osmFloors?: number;
  heightSource?: '2.5d' | 'osm';
  source?: 'osm' | 'google_ob';
  obConfidence?: number;
  minSpanM: number;
  maxSpanM: number;
  hasPoisInside: boolean;
  poiCategories?: readonly string[];
  name?: string;
}

export interface BuildingArchetypeRule {
  id: BuildingArchetypeId;
  displayName: string;
  /** Matching `TileBuilding.styleCode` values. */
  styleCodes: readonly number[];
  /** Typical floor count range (informed by Google 2.5D when available). */
  floorRange: readonly [number, number];
  /** Typical height range in meters (`heightDm * 0.1`). */
  heightRangeM: readonly [number, number];
  /** Preferred shader material presets from `kit/materials.ts`. */
  preferredMaterials: readonly WallMaterialStyleKey[];
  /** Primary roof form expected for this typology. */
  roofType: 'pitched_clay_tile' | 'flat_parapet_terrace' | 'gable_metal' | 'vault_dome_belltower' | 'light_canopy';
  /** Typical ground-floor usage notes. */
  groundFloorProfile: string;
  /** Typical upper-floor usage notes. */
  upperFloorProfile: string;
  /** Key Google 2.5D / OSM signals that favor this classification. */
  dataSignals: readonly string[];
}

export const BUILDING_ARCHETYPE_RULES: Readonly<Record<BuildingArchetypeId, BuildingArchetypeRule>> = {
  casa_colonial_1_2: {
    id: 'casa_colonial_1_2',
    displayName: 'Casa colonial / tradicional revocada (1–2 pisos)',
    styleCodes: [1],
    floorRange: [1, 2],
    heightRangeM: [3.2, 7.6],
    preferredMaterials: ['stucco'],
    roofType: 'pitched_clay_tile',
    groundFloorProfile: 'Puerta de madera enmarcada, ventanas con reja/postigo, zócalo pintado bajo y contador junto al acceso.',
    upperFloorProfile: 'Balcón corrido o julieta en hierro/madera con puertas-ventana verticales y alero con canes.',
    dataSignals: ['styleCode === 1', 'heightSource === "2.5d" con 3.2–7.6 m', 'floors <= 2', 'sin POIs masivos de oficina'],
  },
  casa_ladrillo_barrial: {
    id: 'casa_ladrillo_barrial',
    displayName: 'Casa o vivienda multifamiliar en ladrillo (1–3 pisos)',
    styleCodes: [0],
    floorRange: [1, 3],
    heightRangeM: [3.5, 10.2],
    preferredMaterials: ['brick', 'stucco'],
    roofType: 'pitched_clay_tile',
    groundFloorProfile: 'Acceso metálico o madera, ventana residencial lateral, zócalo oscuro y garaje opcional si ancho >= 6 m.',
    upperFloorProfile: 'Ventanas enmarcadas centradas por módulo, balcón sencillo en 2°/3° piso, tanque o terraza parcial en ladera.',
    dataSignals: ['styleCode === 0', 'heightDm 35–102 (2.5D)', 'floors 1..3', 'source "osm" o "google_ob" >= 0.70'],
  },
  comercio_mixto_2_4: {
    id: 'comercio_mixto_2_4',
    displayName: 'Edificación mixta comercial + vivienda (2–4 pisos)',
    styleCodes: [0, 1, 2],
    floorRange: [2, 4],
    heightRangeM: [6.8, 14.5],
    preferredMaterials: ['stucco', 'brick', 'modern_panel'],
    roofType: 'flat_parapet_terrace',
    groundFloorProfile: 'Cortina metálica enrollable, faja comercial de color contrastado, toldo/marquesina, letrero horizontal y paso de acceso.',
    upperFloorProfile: 'Balcones con baranda metálica o ventanales corridos residenciales/oficinas sobre cornisa divisoria.',
    dataSignals: ['poisInside.length > 0 (shop, restaurant, cafe, pharmacy, bank)', 'frente sobre vía roadClass <= 2', 'floors 2..4'],
  },
  edificio_residencial_alto: {
    id: 'edificio_residencial_alto',
    displayName: 'Edificio residencial en altura (5+ pisos)',
    styleCodes: [0, 2],
    floorRange: [5, 30],
    heightRangeM: [15.0, 95.0],
    preferredMaterials: ['brick', 'modern_panel'],
    roofType: 'flat_parapet_terrace',
    groundFloorProfile: 'Basamento o portería con acceso doble/marquesina, muro de zócalo, caja de medidores y parqueadero/rampa.',
    upperFloorProfile: 'Ritmo repetitivo de balcones y ventanas por piso con losas/aleros divisorios y antepecho continuo en azotea.',
    dataSignals: ['heightSource === "2.5d" con heightDm >= 150', 'floors >= 5', 'minSpanM >= 8.0'],
  },
  torre_corporativa_moderna: {
    id: 'torre_corporativa_moderna',
    displayName: 'Torre moderna de oficinas / servicios',
    styleCodes: [2],
    floorRange: [5, 40],
    heightRangeM: [18.0, 140.0],
    preferredMaterials: ['modern_panel'],
    roofType: 'flat_parapet_terrace',
    groundFloorProfile: 'Lobby de doble altura con vidrio continuo, pórtico o marquesina limpia y faja de acceso peatonal.',
    upperFloorProfile: 'Ventanales continuos en banda (`emitRibbonWindowBand`), juntas modulares y remate/parapeto técnico en cubierta.',
    dataSignals: ['styleCode === 2', 'heightDm >= 180', 'POIs tipo office/bank/hotel/mall o nombre "Torre"/"Edificio"'],
  },
  iglesia_patrimonial: {
    id: 'iglesia_patrimonial',
    displayName: 'Iglesia / catedral / templo patrimonial',
    styleCodes: [3],
    floorRange: [2, 8],
    heightRangeM: [9.0, 65.0],
    preferredMaterials: ['ashlar_stone', 'stucco', 'brick'],
    roofType: 'vault_dome_belltower',
    groundFloorProfile: 'Atrio elevado con escalinata frontal, zócalo de piedra/mármol y 1 o 3 portales de madera en arco.',
    upperFloorProfile: 'Pilastras, entablamento con dentículos, balaustrada con urnas, ventanas celosía en arco, campanario, reloj y cruz.',
    dataSignals: ['styleCode === 3', 'POI worship / nombre "Iglesia"/"Catedral"/"Parroquia"/"Basílica"'],
  },
  bodega_industrial: {
    id: 'bodega_industrial',
    displayName: 'Bodega / taller / nave industrial',
    styleCodes: [4],
    floorRange: [1, 3],
    heightRangeM: [4.5, 13.0],
    preferredMaterials: ['corrugated_metal', 'brick'],
    roofType: 'gable_metal',
    groundFloorProfile: 'Portones anchos de cortina metálica para carga, pocas ventanas bajas y zócalo resistente.',
    upperFloorProfile: 'Celosías altas de ventilación o franja de iluminación natural bajo cumbrera.',
    dataSignals: ['styleCode === 4', 'huella ancha (maxSpanM >= 14)', 'baja relación altura/huella (heightM < minSpanM)'],
  },
  hospital_equipamiento: {
    id: 'hospital_equipamiento',
    displayName: 'Hospital / colegio / equipamiento institucional',
    styleCodes: [5],
    floorRange: [2, 10],
    heightRangeM: [7.0, 35.0],
    preferredMaterials: ['modern_panel', 'stucco', 'brick'],
    roofType: 'flat_parapet_terrace',
    groundFloorProfile: 'Acceso institucional amplio con marquesina, señalización clara, rampas/rebajes y franja podotáctil exterior.',
    upperFloorProfile: 'Ventanales regulares en banda, circulación ordenada y parapeto perimetral limpio.',
    dataSignals: ['styleCode === 5', 'POI hospital/clinic/school/university/townhall'],
  },
  quiosco_anexo_bajo: {
    id: 'quiosco_anexo_bajo',
    displayName: 'Quiosco, cuarto útil o anexo bajo',
    styleCodes: [0, 1, 2],
    floorRange: [1, 1],
    heightRangeM: [2.2, 4.2],
    preferredMaterials: ['stucco', 'corrugated_metal'],
    roofType: 'light_canopy',
    groundFloorProfile: 'Ventanilla única o cierre sencillo; sin balcones, cornisas pesadas ni detalles de azotea.',
    upperFloorProfile: 'No aplica (1 solo nivel).',
    dataSignals: ['heightDm < 42 (2.5D)', 'minSpanM < 3.6', 'o source === "google_ob" con obConfidence < 0.65'],
  },
};

export interface BuildingElementPlacementRule {
  elementId: string;
  displayName: string;
  modulePath: string;
  symbolName: string;
  floorBands: readonly BuildingFloorBand[];
  faces: readonly BuildingFaceRole[];
  archetypes: readonly BuildingArchetypeId[];
  /** Typical vertical mounting range above local floor/sidewalk (meters). */
  heightAboveFloorM?: readonly [number, number];
  /** Typical horizontal spacing along a facade bay (meters). */
  baySpacingM?: readonly [number, number];
  /** Conditions derived from Google 2.5D, OSM polygons, and road proximity. */
  dataConditions: string;
  /** Anti-pattern / exclusion notes to avoid messy geometry. */
  exclusions: string;
}

export const BUILDING_ELEMENT_PLACEMENT_RULES: readonly BuildingElementPlacementRule[] = [
  {
    elementId: 'wood_portal_door',
    displayName: 'Portal / puerta principal de madera',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/openings.ts',
    symbolName: 'emitWoodPortalDoor',
    floorBands: ['ground'],
    faces: ['street_front', 'secondary_street'],
    archetypes: ['iglesia_patrimonial', 'casa_colonial_1_2'],
    heightAboveFloorM: [0.0, 3.8],
    dataConditions: 'Colocar centrado sobre el eje del polígono frontal (1 en casas, 1 o 3 en iglesias con ancho >= 14 m).',
    exclusions: 'Nunca en medianeros (`party_wall`) ni cuando `source === "google_ob"` de baja confianza.',
  },
  {
    elementId: 'framed_window',
    displayName: 'Ventana enmarcada residencial / tradicional',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/openings.ts',
    symbolName: 'emitFramedWindow',
    floorBands: ['ground', 'second', 'upper'],
    faces: ['street_front', 'secondary_street', 'rear'],
    archetypes: ['casa_colonial_1_2', 'casa_ladrillo_barrial', 'comercio_mixto_2_4', 'iglesia_patrimonial'],
    heightAboveFloorM: [1.1, 2.7],
    baySpacingM: [2.4, 3.8],
    dataConditions: 'Distribuir por módulos solo si la longitud de la cara >= 3.6 m; repetir verticalmente según `floors` (Google 2.5D).',
    exclusions: 'Omitir en medianeros (`party_wall`) y en primer piso si hay cortina metálica comercial.',
  },
  {
    elementId: 'ribbon_window_band',
    displayName: 'Ventanal continuo en banda',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/openings.ts',
    symbolName: 'emitRibbonWindowBand',
    floorBands: ['second', 'upper'],
    faces: ['street_front', 'secondary_street'],
    archetypes: ['torre_corporativa_moderna', 'edificio_residencial_alto', 'hospital_equipamiento', 'comercio_mixto_2_4'],
    heightAboveFloorM: [0.95, 2.65],
    dataConditions: 'Usar en `styleCode === 2` o `5` cuando `minSpanM >= 6.0` y `heightDm >= 90`.',
    exclusions: 'Evitar en casas coloniales (`styleCode === 1`) ni en quioscos (`heightDm < 42`).',
  },
  {
    elementId: 'louver_panel',
    displayName: 'Persiana / celosía de ventilación',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/openings.ts',
    symbolName: 'emitLouverPanel',
    floorBands: ['upper', 'top'],
    faces: ['street_front', 'secondary_street', 'rear'],
    archetypes: ['iglesia_patrimonial', 'bodega_industrial'],
    heightAboveFloorM: [2.2, 4.5],
    dataConditions: 'En campanarios de iglesias o parte alta de fachadas industriales (`styleCode === 4`).',
    exclusions: 'No mezclar en fachadas acristaladas modernas.',
  },
  {
    elementId: 'shutter_box',
    displayName: 'Cortina metálica comercial enrollable',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/materials.ts',
    symbolName: 'emitWallShutterBox',
    floorBands: ['ground'],
    faces: ['street_front', 'secondary_street'],
    archetypes: ['comercio_mixto_2_4', 'bodega_industrial'],
    heightAboveFloorM: [2.5, 3.0],
    baySpacingM: [3.2, 5.5],
    dataConditions: 'Activar si `poisInside` tiene comercio/taller o frente sobre vía `roadClass <= 2` con ancho de vano >= 2.8 m.',
    exclusions: 'Evitar en iglesias, hospitales o casas puramente residenciales en calle peatonal.',
  },
  {
    elementId: 'storefront_band',
    displayName: 'Faja / aviso comercial horizontal',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/facade.ts',
    symbolName: 'emitStorefrontBand',
    floorBands: ['ground'],
    faces: ['street_front', 'secondary_street'],
    archetypes: ['comercio_mixto_2_4', 'torre_corporativa_moderna'],
    heightAboveFloorM: [2.9, 3.65],
    dataConditions: 'Generar sobre cada local con entrada en `poisInside` o frente comercial.',
    exclusions: 'Omitir en fachadas traseras y medianeros.',
  },
  {
    elementId: 'iron_balcony',
    displayName: 'Balcón con baranda de hierro forjado',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/facade.ts',
    symbolName: 'emitIronBalcony',
    floorBands: ['second', 'upper'],
    faces: ['street_front', 'secondary_street'],
    archetypes: ['casa_colonial_1_2', 'casa_ladrillo_barrial', 'comercio_mixto_2_4', 'edificio_residencial_alto'],
    heightAboveFloorM: [0.0, 1.0],
    baySpacingM: [3.4, 5.6],
    dataConditions: 'Solo desde el 2° piso cuando `floors >= 2` (2.5D) y holgura al sardinel/vía vehicular >= 0.8 m.',
    exclusions: 'Nunca en planta baja, medianeros, bodegas ni si el polígono invade la calzada.',
  },
  {
    elementId: 'overhanging_eaves',
    displayName: 'Alero volado con canes de madera',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/facade.ts',
    symbolName: 'emitOverhangingEaves',
    floorBands: ['top'],
    faces: ['street_front', 'secondary_street'],
    archetypes: ['casa_colonial_1_2', 'casa_ladrillo_barrial'],
    dataConditions: 'Combinar siempre con `emitPitchedRoofW` / `emitPitchedRoofU` en techos de teja de barro.',
    exclusions: 'No usar en terrazas planas con parapeto ni en torres modernas.',
  },
  {
    elementId: 'pitched_roof',
    displayName: 'Cubierta inclinada en teja de barro',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/roofs.ts',
    symbolName: 'emitPitchedRoofW / emitPitchedRoofU',
    floorBands: ['roof'],
    faces: ['street_front', 'secondary_street', 'rear'],
    archetypes: ['casa_colonial_1_2', 'casa_ladrillo_barrial', 'iglesia_patrimonial'],
    dataConditions: 'Preferir cuando `floors <= 3` y `styleCode` es `0`, `1` o `3`; orientar cumbrera paralela al eje más largo.',
    exclusions: 'No aplicar si Google 2.5D indica altura de torre (`heightDm >= 150`) o `styleCode === 2` / `5`.',
  },
  {
    elementId: 'balustrade_and_urns',
    displayName: 'Balaustrada clásica y urnas de remate',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/facade.ts',
    symbolName: 'emitBalustradeRun + emitUrnFinial',
    floorBands: ['top', 'roof'],
    faces: ['street_front', 'secondary_street'],
    archetypes: ['iglesia_patrimonial'],
    dataConditions: 'Reservado para templos, catedrales o rampas/atrios patrimoniales con `styleCode === 3`.',
    exclusions: 'No usar en vivienda común ni edificios modernos.',
  },
  {
    elementId: 'dentil_course',
    displayName: 'Cornisa con dentículos / casetones',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/facade.ts',
    symbolName: 'emitDentilCourse',
    floorBands: ['top'],
    faces: ['street_front', 'secondary_street'],
    archetypes: ['iglesia_patrimonial', 'casa_colonial_1_2'],
    dataConditions: 'Inmediatamente bajo la cornisa principal en edificios patrimoniales o neoclásicos.',
    exclusions: 'Evitar en anexos bajos (`heightDm < 42`).',
  },
  {
    elementId: 'wall_socle_plinth',
    displayName: 'Zócalo inferior protector',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/materials.ts',
    symbolName: 'emitWallSoclePlinth',
    floorBands: ['ground'],
    faces: ['street_front', 'secondary_street'],
    archetypes: ['iglesia_patrimonial', 'casa_colonial_1_2', 'casa_ladrillo_barrial', 'comercio_mixto_2_4'],
    heightAboveFloorM: [0.0, 1.5],
    dataConditions: 'Compensa pendientes de terreno (laderas) y unifica visualmente el encuentro con la acera.',
    exclusions: 'No sobreponer sobre cortinas enrollables ni accesos.',
  },
  {
    elementId: 'wall_downspout',
    displayName: 'Bajante vertical de aguas lluvias',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/materials.ts',
    symbolName: 'emitWallDownspout',
    floorBands: ['full_height'],
    faces: ['corner_bay', 'street_front'],
    archetypes: ['casa_colonial_1_2', 'casa_ladrillo_barrial', 'comercio_mixto_2_4', 'bodega_industrial'],
    dataConditions: 'En bordes extremos de fachada (junta entre dos edificios) cuando hay alero o terraza.',
    exclusions: 'No colocar en el centro de vitrinas ni frente a puertas.',
  },
  {
    elementId: 'wall_meter_box',
    displayName: 'Caja de contador eléctrico / gas',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/materials.ts',
    symbolName: 'emitWallMeterBox',
    floorBands: ['ground'],
    faces: ['street_front', 'secondary_street'],
    archetypes: ['casa_colonial_1_2', 'casa_ladrillo_barrial', 'comercio_mixto_2_4'],
    heightAboveFloorM: [1.1, 1.6],
    dataConditions: '1 unidad junto al acceso principal en casas o hasta 1 cada 10 m en bloques residenciales.',
    exclusions: 'Evitar en monumentos religiosos o vitrinas totalmente acristaladas.',
  },
  {
    elementId: 'clock_cross_banner',
    displayName: 'Reloj, cruz de remate y pendón colgante',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/props.ts',
    symbolName: 'emitClockDial / emitCrossFinial / emitHangingBanner',
    floorBands: ['upper', 'top', 'roof'],
    faces: ['street_front'],
    archetypes: ['iglesia_patrimonial'],
    dataConditions: 'Solo en hitos religiosos/cívicos confirmados por nombre/POI.',
    exclusions: 'No dispersar automáticamente sobre edificios genéricos.',
  },
];

/**
 * Pure helper classifying a `TileBuilding` into a likely architectural archetype
 * from real OSM + Google Open Buildings v3 + Google 2.5D attributes.
 *
 * NOTE: Ready for future algorithms; NOT called by any live tile builder yet.
 */
export function classifyBuildingArchetypeHint(input: BuildingMetadataInput): BuildingArchetypeId {
  const heightM = input.heightDm * 0.1;
  const floors = Math.max(1, input.floors || Math.round(heightM / 3.1));
  const lowerName = (input.name ?? '').toLowerCase();
  const isLowConfOb = input.source === 'google_ob' && (input.obConfidence ?? 1) < 0.65;

  if (
    input.styleCode === 3 ||
    /iglesia|catedral|parroquia|bas[ií]lica|capilla/.test(lowerName) ||
    input.poiCategories?.some((c) => /church|worship|cathedral/i.test(c))
  ) {
    return 'iglesia_patrimonial';
  }
  if (
    input.styleCode === 5 ||
    /hospital|cl[ií]nica|colegio|escuela|universidad|alcald[ií]a/.test(lowerName) ||
    input.poiCategories?.some((c) => /hospital|clinic|school|university/i.test(c))
  ) {
    return 'hospital_equipamiento';
  }
  if (input.styleCode === 4) {
    return 'bodega_industrial';
  }
  if (heightM < 4.2 || input.minSpanM < 3.6 || (isLowConfOb && floors <= 1)) {
    return 'quiosco_anexo_bajo';
  }
  if (input.styleCode === 2 && heightM >= 18.0) {
    return 'torre_corporativa_moderna';
  }
  if (heightM >= 15.0 || floors >= 5) {
    return 'edificio_residencial_alto';
  }
  if (input.hasPoisInside && floors >= 2 && floors <= 4) {
    return 'comercio_mixto_2_4';
  }
  if (input.styleCode === 1) {
    return 'casa_colonial_1_2';
  }
  return 'casa_ladrillo_barrial';
}
