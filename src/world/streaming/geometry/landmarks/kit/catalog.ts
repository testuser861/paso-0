/**
 * Unified Modular Asset Taxonomy & Placement Catalog
 *
 * Machine-readable index of reusable building parts, wall textures, traffic signs,
 * sidewalk details, road markings/speed humps, and vegetation metadata.
 *
 * Purpose:
 * - Centralize WHERE each asset family lives in code.
 * - Document WHERE each asset typically goes in the urban scene (setbacks, spacing, road classes).
 * - Serve as the contract for a FUTURE map-fill / bake algorithm WITHOUT altering live tiles today.
 */

export type AssetFamily =
  | 'core'
  | 'openings'
  | 'roofs'
  | 'facade'
  | 'props'
  | 'materials'
  | 'traffic_signs'
  | 'sidewalk_details'
  | 'road_details'
  | 'vegetation';

export type AssetPlacementZone =
  | 'building_facade'
  | 'building_roof'
  | 'building_entrance'
  | 'atrium_or_plaza'
  | 'sidewalk_inner'    // Pegado a fachada (zóc., bajantes, contadores, toldos)
  | 'sidewalk_furniture' // Franja de amoblamiento (0.45–1.0 m del sardinel)
  | 'sidewalk_curb'     // Borde exacto del sardinel (rebajes, podotáctil, sumideros)
  | 'intersection'      // Esquinas y cruces viales
  | 'roadway'           // Calzada vehicular (resaltos, cebras, cajas amarillas, tachas)
  | 'green_area';       // Parques, alcorques, materas, riberas

export interface AssetPlacementRecord {
  id: string;
  family: AssetFamily;
  displayName: string;
  modulePath: string;
  symbolName: string;
  targetBuffer: 'wallsBuf' | 'trimBuf' | 'roofBuf' | 'treeSystem';
  zones: readonly AssetPlacementZone[];
  /** Typical distance from roadway curb (meters), when applicable. */
  curbOffsetM?: readonly [number, number];
  /** Typical repeat spacing along a street or facade (meters). */
  spacingM?: readonly [number, number];
  /** Typical OSM / road class affinity (`<= 3` vehicular, `>= 4` pedestrian). */
  roadClassHint?: string;
  /** Short placement guidance for future scatter/bake algorithms. */
  placementNotes: string;
}

export const ASSET_PLACEMENT_CATALOG: readonly AssetPlacementRecord[] = [
  // ---- Wall textures & facade surface details ----
  {
    id: 'wall_material_presets',
    family: 'materials',
    displayName: 'Presets de textura de pared (shader aMatParams)',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/materials.ts',
    symbolName: 'WALL_MATERIAL_PRESETS',
    targetBuffer: 'wallsBuf',
    zones: ['building_facade'],
    placementNotes: 'Cinco estilos nativos del shader: stucco (0.0), brick (0.25), modern_panel (0.50), corrugated_metal (0.75) y ashlar_stone (1.0).',
  },
  {
    id: 'wall_downspout',
    family: 'materials',
    displayName: 'Bajante de aguas lluvias',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/materials.ts',
    symbolName: 'emitWallDownspout',
    targetBuffer: 'trimBuf',
    zones: ['building_facade', 'sidewalk_inner'],
    placementNotes: 'En límites laterales entre dos fachadas o esquinas bajo aleros, desde cubierta hasta la acera.',
  },
  {
    id: 'wall_meter_box',
    family: 'materials',
    displayName: 'Caja de contador eléctrico / gas',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/materials.ts',
    symbolName: 'emitWallMeterBox',
    targetBuffer: 'trimBuf',
    zones: ['sidewalk_inner', 'building_facade'],
    placementNotes: 'Adosada a 1.1–1.6 m de altura junto a accesos residenciales o locales comerciales.',
  },
  {
    id: 'wall_shutter_box',
    family: 'materials',
    displayName: 'Cortina / cajón metálico comercial',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/materials.ts',
    symbolName: 'emitWallShutterBox',
    targetBuffer: 'trimBuf',
    zones: ['building_entrance'],
    placementNotes: 'Sobre vanos comerciales en primer piso (2.5–3.0 m de altura).',
  },
  {
    id: 'wall_socle_plinth',
    family: 'materials',
    displayName: 'Zócalo protector con remate',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/materials.ts',
    symbolName: 'emitWallSoclePlinth',
    targetBuffer: 'trimBuf',
    zones: ['building_facade', 'sidewalk_inner'],
    placementNotes: 'Base inferior (0.9–1.8 m) en iglesias, edificios patrimoniales y fachadas comerciales contra humedad.',
  },

  // ---- Traffic signs ----
  {
    id: 'traffic_sign_sr_pare',
    family: 'traffic_signs',
    displayName: 'Señal Pare (SR-01)',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/trafficSigns.ts',
    symbolName: 'emitTrafficSign',
    targetBuffer: 'trimBuf',
    zones: ['intersection', 'sidewalk_furniture'],
    curbOffsetM: [0.5, 0.8],
    roadClassHint: 'roadClass <= 3',
    placementNotes: 'Esquina antes del paso peatonal en cruces sin semáforo, mirando hacia el flujo vehicular entrante.',
  },
  {
    id: 'traffic_sign_sr_prohibido_parquear',
    family: 'traffic_signs',
    displayName: 'Prohibido Parquear (SR-28)',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/trafficSigns.ts',
    symbolName: 'emitTrafficSign',
    targetBuffer: 'trimBuf',
    zones: ['sidewalk_furniture'],
    curbOffsetM: [0.45, 0.75],
    spacingM: [35, 60],
    roadClassHint: 'roadClass <= 2',
    placementNotes: 'Tramos comerciales densos, frentes de iglesias, hospitales, bancos y corredores de buses.',
  },
  {
    id: 'traffic_sign_sp_peatones',
    family: 'traffic_signs',
    displayName: 'Zona Peatonal / Cebra (SP-46)',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/trafficSigns.ts',
    symbolName: 'emitTrafficSign',
    targetBuffer: 'trimBuf',
    zones: ['sidewalk_furniture', 'intersection'],
    curbOffsetM: [0.5, 0.8],
    roadClassHint: 'roadClass <= 3',
    placementNotes: '15–30 m antes de pasos cebra, parques principales, colegios o templos.',
  },
  {
    id: 'traffic_sign_sp_reductor',
    family: 'traffic_signs',
    displayName: 'Reductor / Resalto (SP-25)',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/trafficSigns.ts',
    symbolName: 'emitTrafficSign',
    targetBuffer: 'trimBuf',
    zones: ['sidewalk_furniture'],
    curbOffsetM: [0.5, 0.8],
    roadClassHint: 'roadClass 2..3',
    placementNotes: '10–25 m antes de cada resalto parabólico instalado en calzada.',
  },
  {
    id: 'traffic_sign_si_paradero',
    family: 'traffic_signs',
    displayName: 'Paradero de Bus (SI-04)',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/trafficSigns.ts',
    symbolName: 'emitTrafficSign',
    targetBuffer: 'trimBuf',
    zones: ['sidewalk_furniture'],
    curbOffsetM: [0.45, 0.75],
    spacingM: [180, 350],
    roadClassHint: 'roadClass <= 2',
    placementNotes: 'En corredores de transporte público, mínimo 8 m lejos de esquinas e intersecciones.',
  },
  {
    id: 'traffic_sign_nomenclatura',
    family: 'traffic_signs',
    displayName: 'Placa de Nomenclatura Vial',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/trafficSigns.ts',
    symbolName: 'emitTrafficSign',
    targetBuffer: 'trimBuf',
    zones: ['intersection', 'building_facade'],
    curbOffsetM: [0.45, 0.9],
    placementNotes: 'Esquinas de manzana a 2.6–3.1 m de altura, en poste o fachada.',
  },

  // ---- Sidewalk details ----
  {
    id: 'sidewalk_bollard',
    family: 'sidewalk_details',
    displayName: 'Bolardo urbano',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/sidewalkDetails.ts',
    symbolName: 'emitBollard',
    targetBuffer: 'trimBuf',
    zones: ['sidewalk_curb', 'atrium_or_plaza', 'intersection'],
    curbOffsetM: [0.35, 0.55],
    spacingM: [1.4, 2.2],
    placementNotes: 'Protege esquinas, pasos peatonales, atrios de iglesias y bordes de plazas contra invasión vehicular.',
  },
  {
    id: 'sidewalk_planter_box',
    family: 'sidewalk_details',
    displayName: 'Matera urbana en concreto',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/sidewalkDetails.ts',
    symbolName: 'emitPlanterBox',
    targetBuffer: 'trimBuf',
    zones: ['atrium_or_plaza', 'sidewalk_furniture'],
    curbOffsetM: [0.6, 1.4],
    spacingM: [6, 12],
    placementNotes: 'Aceras anchas (>= 3.0 m), plazas y esquinas peatonales; combinable con `arbusto` de `vegetationCatalog.ts`.',
  },
  {
    id: 'sidewalk_trash_bin',
    family: 'sidewalk_details',
    displayName: 'Caneca pública',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/sidewalkDetails.ts',
    symbolName: 'emitTrashBin',
    targetBuffer: 'trimBuf',
    zones: ['sidewalk_furniture', 'atrium_or_plaza'],
    curbOffsetM: [0.45, 0.75],
    spacingM: [30, 60],
    placementNotes: 'Cerca de paraderos, accesos de parques principales y zonas comerciales de alto flujo.',
  },
  {
    id: 'sidewalk_storm_grate',
    family: 'sidewalk_details',
    displayName: 'Sumidero / rejilla pluvial',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/sidewalkDetails.ts',
    symbolName: 'emitStormGrate',
    targetBuffer: 'trimBuf',
    zones: ['sidewalk_curb', 'intersection'],
    curbOffsetM: [0.0, 0.45],
    spacingM: [35, 65],
    placementNotes: 'En cuneta junto al sardinel, aguas arriba de pasos cebra y puntos bajos de pendiente.',
  },
  {
    id: 'sidewalk_manhole_cover',
    family: 'sidewalk_details',
    displayName: 'Tapa de alcantarilla',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/sidewalkDetails.ts',
    symbolName: 'emitManholeCover',
    targetBuffer: 'trimBuf',
    zones: ['roadway', 'sidewalk_furniture'],
    spacingM: [45, 90],
    placementNotes: 'En eje de calzada, intersecciones o cámaras de servicios sobre acera.',
  },
  {
    id: 'sidewalk_tactile_strip',
    family: 'sidewalk_details',
    displayName: 'Franja podotáctil amarilla',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/sidewalkDetails.ts',
    symbolName: 'emitTactileStrip',
    targetBuffer: 'trimBuf',
    zones: ['sidewalk_curb', 'intersection'],
    curbOffsetM: [0.25, 0.85],
    placementNotes: 'Inmediatamente detrás de cada rebaje peatonal (`emitCurbRamp`) y antes de escalinatas públicas.',
  },
  {
    id: 'sidewalk_curb_ramp',
    family: 'sidewalk_details',
    displayName: 'Rebaje peatonal de sardinel',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/sidewalkDetails.ts',
    symbolName: 'emitCurbRamp',
    targetBuffer: 'trimBuf',
    zones: ['sidewalk_curb', 'intersection'],
    curbOffsetM: [0.0, 1.2],
    placementNotes: 'Alineado 1:1 con los extremos de cada paso cebra (`emitZebraCrossing`).',
  },

  // ---- Roadway details & traffic calming ----
  {
    id: 'road_speed_hump',
    family: 'road_details',
    displayName: 'Reductor de velocidad / resalto parabólico',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/roadDetails.ts',
    symbolName: 'emitSpeedHump',
    targetBuffer: 'trimBuf',
    zones: ['roadway'],
    spacingM: [60, 140],
    roadClassHint: 'roadClass 2..3 (evitar autopistas class 0)',
    placementNotes: 'Frente a colegios, parques, iglesias y entradas a barrios; emparejar con señal `SP-25` 10–25 m antes.',
  },
  {
    id: 'road_zebra_crossing',
    family: 'road_details',
    displayName: 'Paso peatonal / cebra',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/roadDetails.ts',
    symbolName: 'emitZebraCrossing',
    targetBuffer: 'trimBuf',
    zones: ['intersection', 'roadway'],
    roadClassHint: 'roadClass 1..3',
    placementNotes: 'En cada acceso de cruce semaforizado o frente a plazas/iglesias; alinear con `emitCurbRamp` y `SP-46`.',
  },
  {
    id: 'road_yellow_grid_box',
    family: 'road_details',
    displayName: 'Caja amarilla de cruce despejado',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/roadDetails.ts',
    symbolName: 'emitYellowGridBox',
    targetBuffer: 'trimBuf',
    zones: ['intersection'],
    roadClassHint: 'roadClass 1..2',
    placementNotes: 'En el polígono central de intersecciones congestionadas, parques principales o salidas de bomberos.',
  },
  {
    id: 'road_stud_row',
    family: 'road_details',
    displayName: 'Fila de estoperoles / tachas viales',
    modulePath: 'src/world/streaming/geometry/landmarks/kit/roadDetails.ts',
    symbolName: 'emitRoadStudRow',
    targetBuffer: 'trimBuf',
    zones: ['roadway'],
    roadClassHint: 'roadClass 1..3',
    placementNotes: 'Bandas transversales de alerta 5–12 m antes de resaltos, glorietas o cruces escolares.',
  },

  // ---- Vegetation system link ----
  {
    id: 'vegetation_catalog',
    family: 'vegetation',
    displayName: 'Catálogo de vegetación y especies desde imagen',
    modulePath: 'src/game3d/trees/vegetationCatalog.ts',
    symbolName: 'CUSTOM_VEGETATION_LIBRARY',
    targetBuffer: 'treeSystem',
    zones: ['green_area', 'atrium_or_plaza', 'sidewalk_furniture'],
    placementNotes: 'Almacena árboles/plantas recreados desde fotos sin alterar `TREE_SPECIES_LIST` (8 especies / 24 modelos activos) hasta el futuro algoritmo/bakeo.',
  },
];
