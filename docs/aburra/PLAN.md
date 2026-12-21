# Plan: Mapa Valle de Aburrá 1:1, por regiones

## 0. Cómo se trabaja este plan
- docs/aburra/PLAN.md, docs/aburra/ESTADO.md y docs/aburra/regions.json son la única memoria del proyecto. Antes de cualquier cambio, léelos completos. Al terminar, actualiza ESTADO.md (y regions.json si corresponde). No dependas de conversaciones anteriores: el trabajo puede continuar desde otra cuenta.
- Primero se hacen las fases de fundación F1 a F6, una vez y en orden. Después el mapa crece región por región, en el orden de regions.json.
- Una región ya horneada nunca se modifica al hornear otra. Solo se regeneran los archivos derivados globales (manifest, graph.bin, supertiles afectados).

## 1. Reglas obligatorias
- No borres ni cambies el comportamiento del mapa de Caldas actual ("Caldas clásico"). CALDAS_MAP sigue siendo el mapa de los tests existentes.
- El juego NO usa Rapier ni ningún motor de física externo. La física es propia (src/game/physics.ts, vehicleImpactPhysics.ts, motoPhysics.ts, ragdollPhysics.ts) con colliders StaticCollider ('box' | 'circle') consultados con queryStaticCollidersNear. Prohibido agregar Rapier, cannon-es, ammo o similares.
- Por ahora el juego NO se empaqueta en Electron ni como .exe. No crees nada de Electron, .exe o instaladores.
- Prohibido dejar TODO, placeholders, datos inventados o funciones simuladas. Si una fase no cabe en una respuesta, divídela en entregas numeradas; cada entrega debe compilar (npx tsc --noEmit) y no empeorar los tests. Al final de cada entrega lista lo que falta, y anótalo también en ESTADO.md.
- Comando de tests: npx tsx --test --test-reporter=tap "src/**/*.test.ts" "tools/**/*.test.ts"
- Línea base: 492 tests. 6 fallan siempre: "officer doorway arrest coords keep hands within contact reach across all vehicle kinds", "urban road traffic spawns police motorcycles more often than police cars", "weapons: radial wheel selection, 3D raycast hits (ped/vehicle/building/ground), and panic reactions", "gradual acceleration and speed-dependent tire-friction braking with real grip scaling", "ragdoll landing on top of motorcycle or any vehicle settles without endless bouncing and cleanly recovers", "player-driven police car matches normal sedan top speed and acceleration". 2 fallan a veces: "pedestrians: spawn and walk on sidewalks or inside Parque plaza rather than asphalt lanes" y "car hitting standing pedestrian ragdoll bounces body onto hood and over roof instead of rocketing ahead". Ningún cambio puede hacer fallar otro test. Nunca desactives ni borres tests.
- Cada fase agrega sus propios tests con node:test. Los tests nunca usan red.
- En el bucle de juego no se crean objetos por frame: reutiliza buffers de trabajo, como ya hace el código.
- El Valle usa los mismos materiales, texturas, worldShaderEnhancer, niebla, ciclo día/noche (solarLighting), clima (weather3d) y postproceso que Caldas. No crees materiales paralelos.
- No subir imágenes de AI Studio (`public/assets/aistudio/`) al repositorio.
- Los datos del Valle de Aburrá van siempre empaquetados por supertile de 2 km en `public/maps/aburra/packs/` (`p_{sx}_{sz}.bin` para `tiles/` y `f_{sx}_{sz}.bin` para `lod/` y `base/b_*`, formato binario `ABPK` v1 sin recomprimir) y nunca como archivos sueltos en el repositorio (para respetar el límite de 1.000 archivos de AI Studio). Solo `manifest.json`, `graph.bin.gz` y `base/index.json` permanecen sueltos.

## 2. Lo que ya existe (no reinventar)
- Proyección en src/game/geo.ts: lngToX, latToZ, xToLng, zToLat, con origen CALDAS_CENTER (6.09185, -75.63567). METERS_PER_DEG_LAT = 110574; METERS_PER_DEG_LNG = 111320·cos(lat0). x = Este, z = -(lat-lat0)·110574 (el norte es -Z). 1 unidad = 1 metro.
- Datos de Caldas (src/game/caldasRealMapData.ts): RawRealRoad = [osmId, roadClass, widthM, oneway, name, flatXZ[]]; RawRealBuilding = [osmId, styleCode(0 ladrillo,1 colonial,2 moderno,3 iglesia,4 industrial,5 hospital), floors, heightM, name, flatPolyXZ[]]; REAL_GREEN_AREAS, REAL_WATERWAYS, REAL_CALDAS_POIS. geo.ts los convierte en CALDAS_ROAD_NODES/CALDAS_ROAD_SEGMENTS, CALDAS_BUILDINGS (BuildingFootprint rectangular, vía buildRealCaldasBuildings) y CALDAS_STATIC_COLLIDERS.
- roadClass: 0 troncal, 1 primaria/secundaria, 2 terciaria, 3 residencial, 4 servicio, 5 peatonal.
- Mundo 3D: src/game3d/worldProps3d.ts (createCaldasWorldProps3D construye todo una sola vez), buildingArchitecture.ts, textures3d.ts, distantSkyline3d.ts (agrupa huellas reales en siluetas lejanas). Motor: src/engine/GameEngine.ts (fases readInput, updateSimulation, updateCamera, syncScene, publishHud).
- Arranque actual: CaldasWorld crea el GameEngine al montarse. En la fase 'title', updateCamera hace orbitar la cámara (radio 64 m alrededor de (-14, 6, 0)) sobre Caldas, y TitleOverlay (onStart, onOpenMap, onOpenSettings, props de gamepad) se dibuja encima. La navegación del título con gamepad se procesa dentro del bucle del motor (dispatchGamepadMenuEvent('title', ...)). Para volver al título se usa resetWorld('title'). GamePhase = 'title' | 'playing' | 'paused' | 'gameover'.
- Población: src/game/populationStreaming.ts (burbuja de peatones y vehículos). NO existe streaming de geometría del mapa.
- Terreno actual: groundHeightAtXZ (fórmula procedural) y terrainVisualHeightAtXZ.
- GPS: findShortestRoadPath y findNearestRoadNode sobre ROAD_NODE_INDEX (Map de strings). Nombres de zona: getSectorName con rectángulos fijos de Caldas.
- Acoplamiento: CALDAS_URBAN_BOUNDS se usa 399 veces; CALDAS_ROAD_NODES 47; CALDAS_BUILDINGS 33; CALDAS_ROAD_SEGMENTS 31; CALDAS_CENTER 27; CALDAS_BOUNDS_XZ 21; CALDAS_SIGNALIZED_NODES 12; CALDAS_OFFLINE_PLACES 12; CALDAS_KIOSCO_XZ 11; CALDAS_STATIC_COLLIDERS 9; CALDAS_POIS 4; CALDAS_GLORIETA 1. Son 24 archivos.

## 3. Objetivo y geometría global (fija, nunca cambiar)
- El selector del menú tiene siempre dos mapas: "Caldas clásico" (el actual, intacto) y "Valle de Aburrá 1:1" (crece por regiones).
- Rectángulo global: lat 6.0550 – 6.3800, lon -75.6800 – -75.5000.
- Origen del Valle: lat0 = 6.2175, lng0 = -75.5900, con las MISMAS fórmulas y constantes que geo.ts.
- Rejilla global de tiles de 500 m, con origen en la esquina noroeste del rectángulo (minX = x de lon -75.6800, minZ = z de lat 6.3800). Id de tile "ix_iz" (ix crece al este, iz al sur, desde 0). Supertiles de 2 km = bloques de 4×4 tiles, id "sx_sz".
- Altura del juego: y = altitud - 1300. Rejilla de alturas de los tiles cada 4 m (126×126 con bordes compartidos).
- Meta final: todas las regiones de regions.json horneadas e integradas, 60 FPS en PC media con el preset gráfico medio, y sin internet (los datos van en public/maps/aburra/).

## 4. F1: Menú nuevo (solo título, carga al elegir)
- La pantalla de título ya no crea el GameEngine ni dibuja 3D. Nuevo componente src/components/TitleScreen.tsx, solo DOM y CSS: el título actual del juego con el mismo estilo que TitleOverlay, un selector de mapa con dos tarjetas ("Caldas clásico" y "Valle de Aburrá 1:1"), y los botones JUGAR, MAPA y OPCIONES.
- La tarjeta del Valle está deshabilitada ("En construcción") mientras ABURRA_ENGINE_READY sea false (constante en src/world/aburraConfig.ts) o el manifest no tenga regiones. Cuando esté habilitada, muestra "Disponible: <regiones integradas>".
- El mapa elegido se guarda en settings (selectedMapId) y se recuerda entre sesiones.
- JUGAR muestra src/components/LoadingScreen.tsx ("Cargando <mapa>…" con progreso real) y recién entonces crea el GameEngine del mapa elegido. Cuando el mundo está listo se pasa directo a 'playing'. Elimina la órbita de cámara de la fase 'title' en GameEngine.updateCamera.
- La navegación con gamepad en el título ya no puede depender del motor: TitleScreen hace su propio bucle requestAnimationFrame leyendo navigator.getGamepads() con las utilidades existentes de src/game/gamepad.ts y src/game/gamepadMenu.ts. El bucle se detiene al salir del título.
- "Volver al título" (pausa y fin de partida) destruye por completo el motor: renderer.dispose(), renderer.forceContextLoss(), quitar el canvas y todos los listeners, silenciar el audio y pausar la radio. Luego vuelve a TitleScreen. Al jugar otra vez se crea un motor nuevo.
- OPCIONES funciona desde el título sin motor: guarda settings y el motor los aplica al crearse. MAPA muestra el mapa del mapa seleccionado (en F1 solo Caldas).
- El flujo título → cargando → jugando → título vive en src/app/appFlow.ts como máquina de estados pura y testeada.

## 5. F2: MapDefinition
- src/game/mapDefinition.ts:
  interface MapDefinition {
    id: string; displayName: string; origin: LatLng;
    boundsXZ; urbanBounds: UrbanBounds; spawn: { lat; lng; headingRad };
    heightAt(x, z): number; visualHeightAt(x, z): number;
    roads: { nodes; segments; signalizedNodes; nearestNode(x,z); shortestPath(a,b) };
    buildings: BuildingFootprint[]; colliders: StaticColliderIndex;
    places: CaldasPlace[]; pois; sectorNameAt(x, z): string;
    isInsidePlayableArea(x, z): boolean;
    streaming: boolean;
  }
- src/game/activeMap.ts: getActiveMap(), setActiveMap(def), subscribe(listener). lngToX/latToZ/xToLng/zToLat usan el origen del mapa activo.
- CALDAS_MAP envuelve los datos actuales sin cambiar ningún valor. Las constantes CALDAS_* se siguen exportando como alias solo para los tests; el código del juego lee siempre del mapa activo. Esto incluye los lugares donde hoy se recorren todos los segmentos o edificios: deben pasar por consultas espaciales del mapa activo, para que en el Valle no recorran cientos de miles de elementos por frame.
- StaticColliderIndex (grilla de 32 m): insertTile(tileId, colliders), removeTile(tileId), queryNear(x, z, r, out[]) que escribe en un arreglo reutilizado. queryStaticCollidersNear delega en él.

## 6. F3: Horneado por regiones (tools/bake-aburra/)
TypeScript ejecutado con tsx. Dependencia de desarrollo permitida: pngjs. Comando: npm run bake:aburra -- --region=<id|siguiente>.
1) Base (solo si falta public/maps/aburra/base/): relieve de baja resolución de todo el rectángulo global, cada 20 m, en supertiles. Sirve para ver montañas lejanas aunque la región no esté horneada.
2) Resolver la región: buscar en OSM la relación boundary=administrative con el nombre de regions.json (comparación sin tildes ni mayúsculas), dentro de la relación indicada en "dentroDe" si existe. Detectar el admin_level real y guardarlo en regions.json. Si hay 0 o varias coincidencias, NO hornear: escribir en el reporte la lista de candidatos (nombre, admin_level, id) y terminar con error. El polígono se recorta al rectángulo global.
3) Tiles de la región: los de la rejilla global cuyo centro cae dentro del polígono y que aún no existen. Los tiles existentes nunca se modifican.
4) Descarga OSM con Overpass (https://overpass-api.de/api/interpreter; tras 3 fallos usa https://overpass.kumi.systems/api/interpreter), en celdas de 2×2 km que cubran esos tiles más un margen de 250 m. Máximo 2 peticiones simultáneas, 2 s entre peticiones, reintentos con espera exponencial ante 429/504. {{bbox}} se reemplaza por "sur,oeste,norte,este". Caché cruda en tools/bake-aburra/.cache/ (agregar a .gitignore).
   Consulta por celda:
   [out:json][timeout:120];
   (
     way["highway"]({{bbox}});
     way["building"]({{bbox}});
     relation["building"]({{bbox}});
     way["waterway"~"^(river|stream|canal)$"]({{bbox}});
     way["natural"="water"]({{bbox}});
     relation["natural"="water"]({{bbox}});
     way["railway"~"^(subway|light_rail|tram|rail)$"]({{bbox}});
     way["aerialway"~"^(gondola|cable_car)$"]({{bbox}});
     way["leisure"~"^(park|pitch|playground|garden)$"]({{bbox}});
     way["landuse"~"^(grass|forest|meadow|residential|industrial|commercial|cemetery)$"]({{bbox}});
     node["amenity"]({{bbox}});
     node["railway"="station"]({{bbox}});
     node["place"]({{bbox}});
   );
   out body;
   >;
   out skel qt;
   Límites (para resolver regiones y nombres de barrio):
   [out:json][timeout:180];
   relation["boundary"="administrative"]["admin_level"~"^(6|7|8|9|10)$"](6.0550,-75.6800,6.3800,-75.5000);
   out geom;
5) Relieve: tiles Terrarium zoom 14 (https://s3.amazonaws.com/elevation-tiles-prod/terrarium/14/{x}/{y}.png), altura = R*256 + G + B/256 - 32768. Remuestrear con interpolación bicúbica a 4 m con suavizado ligero (la fuente tiene ~30 m).
6) Topología:
   - Grafo: nodos OSM compartidos por 2 o más vías, más los extremos. Respetar oneway, junction=roundabout, layer, bridge y tunnel. Ancho: width o lanes×3.5 si existen; si no: motorway/trunk 14 m (roadClass 0), primary 11 y secondary 9 (1), tertiary 8 (2), residential/unclassified/living_street 6 (3), service 4 (4), pedestrian/footway/steps 3 (5).
   - Cada tile guarda dos cosas: la geometría de calles recortada a su borde (para dibujar, sin solaparse con el vecino), y las aristas del grafo con ids de nodos OSM sin recortar (cada arista pertenece al tile donde cae su punto medio). Así el grafo se une solo cuando se hornea el tile vecino.
   - Calles sobre el terreno: aplanar un corredor de (ancho + 4 m) bajo cada vía a nivel, sin peralte lateral, pendiente longitudinal suavizada (máximo 18%), talud de 6 m.
   - Puentes: el tablero interpola entre las alturas del terreno en ambos estribos, con gálibo mínimo de max(5 m, layer×6 m). Pilares cada 25 m. Túneles: no modifican el terreno; se dibujan solo sus bocas.
   - Edificios: polígono real simplificado (tolerancia 0,3 m, máximo 32 vértices). Altura: height, o building:levels×3.2, o por defecto (house 6,4; apartments 12; commercial 8; industrial 9; church 14; resto 6,4). baseY = altura mínima del terreno bajo el polígono (el render entierra 5 m extra). styleCode con los códigos de RawRealBuilding. Cada edificio va al tile de su centroide.
   - Agua: cauce del río Medellín tallado 5 m bajo las orillas, con el ancho de los polígonos de agua; quebradas 1,5 m.
   - Metro y tranvía: si son bridge=yes, viaducto a gálibo de 8 m con pilares cada 30 m. Estaciones como POI.
   - Bordes: la fila o columna de alturas compartida con un tile que ya existe se copia exacta del vecino. Los aplanados de calles y ríos que llegan a ese borde se mezclan hacia esos valores fijos sin modificar al vecino.
   - Barrio y municipio: grilla de 50 m por tile con ids, más una tabla global de nombres.
   - Teletransporte de la región: el nodo place=city|town|suburb|neighbourhood con el nombre de la región, o si no existe, el centroide del polígono. Se guarda en regions.json.
7) Salida en public/maps/aburra/:
   - manifest.json: { version, origin, tileSize: 500, gridOriginXZ, cols, rows, heightBase: 1300, heightSpacing: 4, regions: [{ id, nombre, tiles[] }], municipalities[], barrios[], tiles: { "ix_iz": { region, bytes, buildings, roads, minY, maxY } }, attribution }.
   - tiles/t_{ix}_{iz}.json.gz: coordenadas locales al centro del tile, en decímetros enteros. Contiene renderRoads (con bridge, tunnel, layer y yDm por vértice si es puente), graphEdges, buildings (campos de RawRealBuilding + baseYdm), water, green, rail, pois y boundaryGrid.
   - tiles/h_{ix}_{iz}.bin.gz: Int16 little-endian 126×126 en decímetros sobre heightBase.
   - lod/l_{sx}_{sz}.json.gz: volúmenes de edificios fusionados por manzana de los tiles horneados. Se regeneran solo los supertiles afectados.
   - base/: relieve de baja resolución de todo el rectángulo (punto 1).
   - graph.bin.gz: grafo global de todos los tiles horneados en formato CSR (Float32 x, z, y; Int32 offsets y vecinos; Uint8 roadClass y oneway; tabla de nombres). Se reconstruye completo en cada horneado.
8) Actualizar regions.json: "horneada": { fecha, tiles, adminLevel }.
9) Reporte tools/bake-aburra/report.md: tiles nuevos; edificios y km de vía; porcentaje del grafo en el componente conectado mayor (advertencia si es menor al 95%); tiles con NaN (debe ser 0, si no, error); puentes y túneles; tamaño total de public/maps/aburra/.
10) Tests con un fixture sin red (tools/bake-aburra/fixtures/) que simule DOS regiones vecinas horneadas una después de la otra. Debe verificar: bordes de altura idénticos, que el tile ya existente no cambia ni un byte, que el grafo se une al hornear la segunda región, y que no hay calles dibujadas dos veces. El horneado del fixture genera además tiles de prueba para los tests de F4 y F5.
11) .github/workflows/bake-aburra.yml: manual (workflow_dispatch), con un input "region" de tipo choice que tiene "siguiente" (por defecto) y todos los ids de regions.json. Corre en ubuntu-latest con Node 22, con permisos contents: write y pull-requests: write. Cachea tools/bake-aburra/.cache con actions/cache, ejecuta npm install --legacy-peer-deps y npm run bake:aburra -- --region=<input>, sube report.md como artifact, hace commit de public/maps/aburra/ y docs/aburra/regions.json en la rama map-data/<id> y abre un PR con gh pr create. Si no puede abrir el PR, deja la rama subida y escribe el enlace en GITHUB_STEP_SUMMARY.

## 7. F4 y F5: Streaming
- src/world/streaming/TileStreamer.ts decide qué tiles cargar según la posición y la velocidad del jugador (precarga en la dirección de movimiento, más lejos en vehículo):
  - Cerca, radio de 1 tile (3×3): edificios con buildingArchitecture, calles, colliders, y segmentos para tráfico y peatones.
  - Medio, hasta 2,5 km: terreno, calles y edificios extruidos simples fusionados por tile; sin colliders.
  - Lejos, hasta 8 km: relieve base y volúmenes lod; distantSkyline3d se alimenta de los volúmenes. Más allá, la niebla.
  - Histéresis: cargar a radio r, descargar a r + 250 m. Caché LRU con tope de memoria según el preset gráfico.
- Web Worker src/world/streaming/tileWorker.ts, creado con new Worker(new URL('./tileWorker.ts', import.meta.url), { type: 'module' }): descarga, descomprime con DecompressionStream('gzip') solo si los 2 primeros bytes son 1f 8b, triangula (ShapeUtils de three), extruye y fusiona por material. Devuelve buffers como Transferables. El hilo principal solo crea BufferGeometry: máximo 1 tile por frame y 2 ms medidos con performance.now().
- Al descargar un tile, dispose() de sus geometrías y texturas propias; nunca de los materiales compartidos. Test: cargar y descargar 200 tiles y verificar que el número de geometrías vuelve al inicial.
- Terreno: un mesh por tile con vértices locales, posicionado en el centro del tile, con normales calculadas usando el borde del vecino y faldones. El relieve base se construye en grupos de 500 m (geometry groups) para ocultar exactamente las celdas cubiertas por tiles finos cargados (el aplanado de calles queda por debajo del relieve base). heightAt(x, z) es bilineal sobre el tile, con respaldo en el relieve base.
- Física: colliders insertados y quitados por tile. Si el tile bajo el jugador no está listo, la simulación del jugador se congela y aparece "Cargando zona…". Nunca caer al vacío.
- Zona jugable: la unión de los tiles horneados. Al llegar al borde hay una barrera invisible y el aviso "Zona aún no disponible". La región siguiente de regions.json se muestra como "Próximamente: <nombre>".
- Población: peatones y tráfico solo sobre segmentos de tiles cercanos cargados. El tráfico navega con el grafo global.
- GPS, minimapa y mapa: A* con heap binario sobre los arreglos tipados de graph.bin, sin Map de strings. Debe tomar menos de 50 ms en toda la zona horneada.
- sectorNameAt devuelve "Barrio, Municipio" a partir de boundaryGrid.
- Precisión: three.js calcula la modelViewMatrix en doble precisión en CPU, así que no se necesita origen flotante, siempre que los vértices sean locales al tile.

## 8. F6: Integración del Valle y habilitación
- VALLE_MAP: MapDefinition con streaming: true sobre el manifest. Punto de aparición: Parque Principal de Caldas (6.09185, -75.63567) a heightAt + 0,1.
- ABURRA_ENGINE_READY = true. La tarjeta del Valle se habilita si además el manifest tiene al menos una región.
- MAPA en el título muestra el mapa del Valle con las regiones disponibles cuando el Valle está seleccionado.
- Menú de desarrollador: teletransporte a cada región integrada (coordenadas de regions.json), más un overlay con FPS, draw calls, tiles por anillo, memoria y tiempo de streaming por frame.
- Créditos visibles en el título y en el mapa: "© colaboradores de OpenStreetMap (ODbL)" y "Relieve: Terrarium / AWS Open Data".

## 9. Integración de una región (se repite por cada región)
- Requisito: la región tiene "horneada" en regions.json y sus tiles están en el manifest.
- Revisar el reporte del horneado y las notas de la región en regions.json.
- Verificar con tests que los tiles de la región cargan, que su grafo está unido a las regiones anteriores, que sectorNameAt devuelve sus barrios y que el teletransporte cae sobre el suelo.
- Arreglar en el código de render, física o población cualquier problema propio de la región (por ejemplo, el primer puente grande o la primera estación de Metro). No modificar los datos horneados a mano: si los datos están mal, corregir el horneador y anotar en ESTADO.md que la región debe re-hornearse.
- Medir con el overlay los presupuestos de la sección 10 en el centro de la región y anotarlos en ESTADO.md.
- Marcar "integrada": { fecha } en regions.json y actualizar ESTADO.md.

## 10. Presupuestos de rendimiento
Con preset medio: como máximo 250 draw calls, 2 ms de streaming por frame en el hilo principal, 1,5 GB de memoria de la pestaña, y ningún tirón mayor de 50 ms al cruzar tiles a 100 km/h.
