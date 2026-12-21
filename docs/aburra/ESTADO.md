# Estado del proyecto Valle de Aburrá

## Fundación
- [x] F0 Documentos y CI
- [x] F1 Menú nuevo (solo título, carga al elegir)
- [x] F2 MapDefinition
- [x] F3 Horneado por regiones
- [x] F4 Streaming de datos
- [x] F5 Streaming visual, física y población
- [x] F6 Integración del Valle y habilitación

## Regiones
Ver docs/aburra/regions.json ("horneada" la llena el workflow, "integrada" la llena la IA).
- [x] `caldas` horneada (2026-12-21): 261 tiles, 3448 edificios, 246.78 km de vías, 70 puentes, 4 túneles, 9.47 MB, grafo 90.6% conectado (por calles cortadas en el borde de la región). Integrada el 2026-12-21.

## Siguiente paso
Re-hornear caldas (workflow con rehornear=true) y luego hornear la-estrella

## Entregas pendientes
(ninguna)

## Decisiones
- `tools/bake-aburra/osmClient.ts` se modificó a mano: servidores `overpass.osm.lat`, `overpass.private.coffee` y `overpass-api.de` con rotación en cada fallo, 9 intentos con espera creciente y mensajes de error legibles.
- `.github/workflows/bake-aburra.yml` guarda la caché aunque falle y tiene 120 minutos de límite.
- F4 implementado en `src/world/streaming/` (`types.ts`, `gzip.ts`, `aburraReaders.ts`, `aburraGraph.ts`, `tileWorker.ts`, `TileStreamer.ts`, `index.ts`, `streaming.test.ts`) sin renderizado: `DecompressionStream('gzip')` solo cuando la cabecera es `0x1f 0x8b`; `heightsY` en metros de juego (`altitud - heightBase`) y `graph.y` fiel al binario (altitud en metros); buffers Transferables deduplicados en `tileWorker.ts`; A* con heap binario sobre arreglos tipados con sellos uint32 sin limpiar arreglos ni usar `Map` de strings.
- F5 implementado en `src/world/streaming/` (`aburraGeometry.ts`, `tilePhysicsAdapter.ts`, `playableBoundary.ts`, `aburraRouting.ts`, `f5.test.ts`), `src/game3d/aburraWorldMaterials.ts` y `src/game3d/AburraStreamingWorld.ts`: materiales compartidos reutilizando `createWorldTextures` y `worldShaderEnhancer` (`customProgramCacheKey`, nunca dispuestos por tile); terreno local con normales cosidas entre vecinos y faldas de 18 m; supertiles base de 2×2 km compactados en un solo `draw call` ocultando celdas de 500 m (`hiddenMask16`); edificios near con `buildingArchitecture` enterrados 5 m extra y mid/far simplificados con `aLodWin` en cero para reusar `buildingLod1Mat`; presupuesto de construcción máximo de 1 tile / 2 ms por frame; colliders `'box'` en `StaticColliderIndex` únicamente para tiles `near`; `populationStreaming.setDynamicDrivableSegments` opcional (Caldas clásico intacto); campos opcionales `zoneWarningText`/`loadingZone` en `HudSnapshot` y `GameHud`; `routeOnAburraGraph` convierte siempre `graph.y` (altitud real en metros) a altura de juego (`altitud - heightBase`).
- F6 implementado con `ABURRA_ENGINE_READY = true`, `VALLE_MAP` (`streaming: true`, origen `(6.2175, -75.59)`, spawn Parque Principal de Caldas `(6.09185, -75.63567)`), adaptador `src/game3d/aburraWorldAdapter.ts` (implementa `WorldProps3D`, evalúa zona jugable/congelamiento y restaura `CALDAS_MAP` en `dispose`), mapa del Valle en `src/components/ValleMapModal.tsx` (conectado en `MapPickerModal` cuando `mapId === 'aburra'`), teletransportes de regiones integradas y overlay en vivo de streaming (FPS, draw calls, tiles C/M/L, caché, memoria JS y ms/frame) en el menú de desarrollador, y créditos obligatorios (`© colaboradores de OpenStreetMap (ODbL)` y `Relieve: Terrarium / AWS Open Data`) visibles en pantalla de título y en el mapa. `CaldasWorld.tsx` y `GameEngine.ts` aceptan `selectedMapId` manteniendo intacto Caldas clásico; al iniciar en Valle se posiciona al jugador en `ABURRA_CALDAS_SPAWN` sin entidades iniciales de Caldas clásico.
- Región `caldas` marcada como `"integrada": { "fecha": "2026-12-21" }` en `docs/aburra/regions.json`. Verificada offline en `src/world/f6.test.ts` (carga real desde `public/maps/aburra/`, teletransporte `(6.0918609, -75.6356917)` dentro de la unión horneada sobre suelo sólido `heightAt + 0.1`, `sectorNameAt` con nombre real de Caldas, A* con conversión `graph.y -> gameY` y `dispose()` con 0 geometrías activas).
- Correcciones pos-F6 del Valle (sin modificar Caldas clásico):
  - `src/world/streaming/tilePhysicsAdapter.ts`: `buildTileStaticColliders` ahora genera colliders `kind: 'poly'` con los vértices reales del edificio en coordenadas de mundo (`pts`), centrados en su centroide, `radius = maxDist + 0.5` y `height` (igual que `buildStaticColliders` en `src/game/geo.ts`), eliminando paredes invisibles en edificios rotados o en L. `StaticColliderIndex` ya indexa `'poly'` por su `radius`. Test añadido para edificio rotado 45°.
  - `src/game/mapDefinition.ts`, `src/game/geo.ts` y `src/world/valleMap.ts`: propiedad opcional `baseAltitudeM` en `MapDefinition` (por defecto `1753` para Caldas clásico; `manifest.heightBase` = `1300` para el Valle). `elevationMetersAtXZ` suma `baseAltitudeM` + altura de juego (Parque de Caldas ~1757 m en lugar de ~2210 m).
  - `src/game3d/aburraWorldAdapter.ts`, `src/components/CaldasrottenMinimap.tsx` y `src/components/CaldasWorld.tsx`: el minimapa ahora dibuja áreas verdes, agua, vías (borde + relleno + guiones troncales) y edificios de los tiles cargados de los anillos cercano y medio con el mismo estilo táctico de Caldas cuando está activo el Valle (y carga el atlas estático de Caldas de forma perezosa solo en modo clásico).
  - `src/world/streaming/tileWorker.ts` y `src/world/streaming/playableBoundary.ts`: corregida detección de Web Worker de módulo (`importScripts` existe en Chromium) y estado «Cargando zona…» mientras carga el manifiesto.
  - `src/game/devTools.ts`: límites verticales de `stepNoclipMovement` relativos al terreno (`nextSurfY - 24` a `nextSurfY + 260`).
  - Eliminada imagen sin uso `public/assets/aistudio/image_acd93af4.png`.
  - `src/world/streaming/aburraGeometry.ts` y `src/game3d/AburraStreamingWorld.ts`: añadido parámetro `sampleStep` a `buildTileTerrainGeometryData` con constantes `TERRAIN_NEAR_SAMPLE_STEP = 1` (126×126, 16 380 vértices con faldones) y `TERRAIN_MID_SAMPLE_STEP = 4` (32×32, 1 152 vértices con faldones, preservando muestras exactas de borde `0` y `srcN - 1` = `125` y normales de vecino a resolución completa). `TileRig` guarda `terrainSampleStep` para reconstruir al cambiar de anillo (`mid <-> near`) y conservar el paso en `refreshTileTerrainNormals`. Añadido test en `src/world/streaming/f5.test.ts` validando conteo de vértices por anillo, coincidencia exacta de bordes entre tiles cercano y medio vecinos (E-O y N-S), faldones y transiciones de anillo.
  - Limpieza: eliminado todo `public/assets/aistudio/` tras verificar 0 referencias en el código, agregado `public/assets/aistudio/` a `.gitignore` y anotada la regla en `docs/aburra/PLAN.md`.
- Mejoras de mobiliario urbano, plazas, andenes y re-horneado del Valle (sin tocar Caldas clásico):
  - `tools/bake-aburra/osmClient.ts`: añadidas en `buildCellOverpassQuery` únicamente las cláusulas `node["natural"="tree"]`, `way["natural"="tree_row"]`, `node["highway"~"^(street_lamp|traffic_signals|crossing|stop)$"]`, `way["place"="square"]`, `way["area:highway"]` y `way["highway"="pedestrian"]["area"="yes"]` (servidores, reintentos y mensajes de error intactos).
  - `tools/bake-aburra/types.ts`, `tools/bake-aburra/topology.ts`, `src/world/streaming/types.ts` y `src/world/streaming/aburraReaders.ts`: añadidos y decodificados con fallback `[]` los campos `trees` (puntos y `tree_row`), `streetLamps`, `trafficSignals`, `crossings` (`crossing`/`stop`) y `plazas` (`place=square`, `area:highway`, `highway=pedestrian` con `area=yes` y parques cuyo nombre contenga `"Parque Principal"` o `"Plaza"`, excluidos de `green` y sin duplicarse como vías).
  - `tools/bake-aburra/index.ts`, `tools/bake-aburra/pipeline.ts` y `.github/workflows/bake-aburra.yml`: añadida opción `--rehornear` e input booleano `rehornear` (por defecto `false`, resto del workflow intacto). Con `--rehornear` solo se borran y regeneran los tiles de la región pedida usando la caché y manteniendo el bloqueo de bordes con regiones vecinas. `tools/bake-aburra/boundaries.ts` normaliza nombres sin duplicar `"caldas"`/`"Caldas"` y no guarda barrios vacíos (`""`).
  - `src/game3d/aburraPropModels.ts`, `src/game3d/aburraWorldMaterials.ts`, `src/world/streaming/aburraGeometry.ts`, `src/game3d/AburraStreamingWorld.ts` y `src/world/streaming/tilePhysicsAdapter.ts`: plazas renderizadas con material de piso de plaza (no pasto); andenes de 2 m a ambos lados de las vías con `roadClass` 1 a 3; árboles, postes de luz y semáforos instanciados por tile (solo anillos `near` y `mid`) reutilizando los modelos y materiales de Caldas clásico (`worldProps3d.ts` intacto); colliders `kind: 'circle'` para postes y semáforos únicamente en el anillo `near`.
  - Tests actualizados en `tools/bake-aburra/bake.test.ts` (`twoNeighborRegionsFixture.ts` con árboles, semáforos y plazas; verificación byte a byte de que `--rehornear` no altera tiles de otra región; purga de municipio duplicado y barrio vacío) y `src/world/streaming/f5.test.ts` (plaza con material de plaza distinto a pasto, andenes de 2 m, instancias en `near`/`mid` y colliders `circle` solo en `near`).

## Problemas conocidos
- El `manifest.json` actual en `public/maps/aburra/` todavía conserva el municipio `"caldas"` duplicado con `"Caldas"` y un barrio vacío; la corrección ya está en el horneador y se limpiará al ejecutar el workflow con `rehornear=true` (no se editan los datos horneados a mano).

## Mediciones de rendimiento
- Pruebas offline (Node.js, `public/maps/aburra/`): A* sobre `graph.bin.gz` de Caldas < 50 ms (~18 ms incluyendo decodificación), fuga de 200 tiles = 0 geometrías retenidas y `dispose()` = 0 geometrías activas. Carga y montaje completo inicial desde disco en test de integración (`f6.test.ts`): ~6.5 s.
- Pendiente de comprobación visual/GPU en navegador con preset medio (draw calls ≤ 250, streaming ≤ 2 ms/frame, RAM ≤ 1.5 GB, sin tirones > 50 ms) mediante el overlay del menú de desarrollador.
