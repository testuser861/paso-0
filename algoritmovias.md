# `algoritmovias.md` — Guía y Prompt de Contexto para Corregir la Red Vial (Modo Experimental)

Este documento resume todo el contexto, arquitectura, reglas y flujo de trabajo del mapa 1:1 de Medellín / Valle de Aburrá para continuar corrigiendo la generación procedural de vías, intersecciones, puentes y aceras **sin depender del historial de otra conversación ni cuenta**.

---

## 1. Cómo usar este documento (Prompt rápido)

En una cuenta o sesión nueva, solo escribe:

```text
lee algoritmovias.md: (adjunto imagen) descripción del problema
```

Al leer este archivo, **debes ejecutar automáticamente el flujo completo de la sección 6** sin pedir confirmaciones innecesarias ni romper nada que ya funcione.

---

## 2. Reglas innegociables (leer siempre primero)

1. **Todo cambio va detrás del flag experimental** (`experimental: true` / `smoothSidewalkTransitions` cuando `roadMode === 'clasico'`).
   - El modo **clásico (`experimental: false`)** debe permanecer **100 % idéntico byte a byte** (verificado por el test #1 de `9_63` en `src/world/streaming/experimentalRoads.test.ts`).
2. **Solo soluciones algorítmicas generales.**
   - **PROHIBIDO** hardcodear IDs de OSM (`osmId`), IDs de cruces (`j_*`) o coordenadas específicas. La regla debe corregir ese patrón geométrico en **todo** el mapa.
3. **No alterar la vara de medir.**
   - **NO** modifiques `tools/red-vial/umbrales.json` ni la lógica de medición en `src/world/streaming/redVialAudit.ts`.
4. **Invalidar la caché del navegador cada vez que cambie la geometría generada.**
   - Incrementa `GEOMETRY_GENERATOR_VERSION` en `src/world/streaming/geometryCache.ts` (+1) para que el usuario vea el cambio inmediatamente al recargar.
5. **No tocar los packs horneados (`public/maps/aburra/`).**
   - Tampoco guardes cambios experimentales en `public/maps/aburra/edits/`.
6. **Responder al usuario en español, breve y claro** (2–3 frases en lenguaje sencillo, salvo que pida detalles técnicos o logs).

---

## 3. Mapa de archivos clave

| Archivo | Propósito |
| --- | --- |
| `src/world/streaming/aburraGeometry.ts` | Generador principal de geometría procedural (`10 931` líneas): calzadas, perfiles conformados, aceras rectas (`emitSideSegment`), esquinas curvas (`emitCornerSidewalkFan`), recorte (`buildSidewalkClipIndex`, `emitClippedSidewalkTopTri`) y muestreo de borde vecino (`sampleClampedSidewalkWidth`, `sampleMiteredEdgeHitOnSeg`). Delega la lógica experimental a `src/world/streaming/experimental/*`. |
| `src/world/streaming/experimentalRoads.ts` | Barril fino de compatibilidad que re-exporta los cinco módulos de `src/world/streaming/experimental/`. |
| `src/world/streaming/experimental/topologiaCruces.ts` | Módulo experimental (`1 364` líneas): preprocesado de vías (`experimentalPreprocessRoads`), cruces falsos en borde/continuaciones (`isFalseContinuationJunction`, `filterExperimentalJunctionNetwork`), ingleteado y armonización de grado 2 (`miterDegree2RoadSeams`, `harmonizeChainedDegree2Transitions`), continuaciones pendientes (`applyPendingLegContinuationsExperimental`) y recorte de solapes transfronterizos (`trimCrossBorderJunctionOverlapsExperimental`). |
| `src/world/streaming/experimental/elevacionPuentes.ts` | Módulo experimental (`489` líneas): cruces reales bajo puentes (`isRealRoadCrossingUnderBridge`), levantamiento en estribos (`shouldLiftJunctionAtBridgeAbutmentExperimental`), acceso directo (`isDirectBridgeAccessContinuation`), fallback al solver clásico con guarda anti-viaducto desbocado (`tryFallbackToClassicBridgeSolutionExperimental`), re-bloqueo a cruces (`relockModifiedAccessRoadsToJunctionsExperimental`) y reconciliación de muros `cut` contra terreno nivelado (`reconcileCutWallsWithGradedTerrain`). |
| `src/world/streaming/experimental/recorteCalzadas.ts` | Módulo experimental (`685` líneas): recorte de bifurcaciones agudas (`applyExperimentalBifurcationTrim`), calzadas dobles solapadas (`resolveOverlappingDualCarriageways`), mezcla suave e interiores de corredores (`applySmoothCorridorBlendExperimental`, `markSmoothCorridorInteriorsAndFlattenExperimental`) y sincronización de vértices de cruce recortados (`syncTrimmedJunctionVertexExperimental`). |
| `src/world/streaming/experimental/andenes.ts` | Módulo experimental (`1 016` líneas): ahusamiento de aceras en accesos de puente (`buildBridgeApproachSidewalkWidthMulFn`), deduplicación de senderos `cls=5` paralelos solapados (`buildDuplicateSidewalkChecker`), alturas suaves de bordillo (`computeSmoothSidewalkCurbHeight`), detección de esquinas mixtas agudas (`isAcuteMixedCornerAtLegSide`) y esquinas mixtas ahusadas (`emitTaperedCornerSidewalk`). |
| `src/world/streaming/experimental/plantaUnificada.ts` | Paso 4, Parte A (solo lectura/diagnóstico; aún no genera geometría): unión booleana exacta en coordenadas enteras (`mm`, `clipper-lib` con `PolyTree`) de calzadas vehiculares y cruces por capa (`tunel`, `suelo`, `puente:1`, `puente:2`…), incluyendo vecinos dentro de `marginM = 40 m` y recortando al rectángulo exacto del tile. Exporta `buildPlantaUnificadaForTile`, `buildPlantaUnificadaDebugData` y comparadores de frontera (`extractSeamIntervalsMm`, `extractSeamVerticesMm`). Vista por capa en Modo Laboratorio («Ver planta unificada»). |
| `src/world/streaming/plantaUnificada.test.ts` | Tests sintéticos de la planta unificada (7/7): bifurcación a 25°, bifurcación en Y, cruce de 4 patas partido por un borde de tile (igualdad exacta en mm), dos calzadas paralelas que se tocan, puente sobre vía y capas separadas, manzana cerrada partida por el borde (hueco interior + `PolyTree`), determinismo y exclusión de `cls=5`. |
| `src/world/streaming/roadCorridors.ts` | Análisis de corredores paralelos y recorte de calzadas solapadas (`1 104` líneas; `smoothTrim` delega mezcla/interiores/sincronización a `experimental/recorteCalzadas.ts`). |
| `src/world/streaming/roadJunctions.ts` | Construcción del grafo y polígonos de intersecciones (`3 745` líneas; `evalJunctionSurfaceY`, esquinas, patas; ganchos experimentales hacia `experimental/topologiaCruces.ts`). |
| `src/world/streaming/bridgeSolver.ts` | Resolución global de puentes y rampas de acceso (`3 879` líneas; ganchos experimentales hacia `experimental/elevacionPuentes.ts`). |
| `src/world/streaming/geometryCache.ts` | Caché IndexedDB LRU (`GEOMETRY_GENERATOR_VERSION` actual: **`44`**). Separada con sufijo `:exp` para experimental. |
| `src/world/streaming/experimentalRoads.test.ts` | Suite de regresión experimental (15/15 tests): identidad byte a byte del clásico en `9_63`, bordes sin cruces falsos, puentes, laderas, costuras en `9_65`, transiciones suaves de aceras mixtas en `9_65`, deduplicación de aceras paralelas `cls=5` solapadas, corredores en ladera `10_60`/`10_59`, muros acotados en `10_61`, curva de `10_60` sin doble muro, reconciliación de muros `cut`/aletas en `10_61`/`10_60`, continuidad vial + transición suave de aceras/parapetos en puentes (`9_62`), aislamiento entre capas en corredores + transición suave de altura y ancho en empalmes de grado 2 (`10_63`), anchos reales en cruces de borde + eliminación de vértices rezagados tras corte + cierre al ras de bifurcaciones escalonadas (`10_62`), y preservación de calles de cruce en bifurcaciones + proyección angular sin grieta + marcas sin huérfanos + recorte de aceras contra quads ingleteados (`9_63`). |
| `src/world/streaming/bridgeSolverExperimental.test.ts` | Tests sintéticos del solver de puentes en modo experimental (gálibos, fallbacks y protección de calles laterales). |
| `tools/red-vial/audit.ts` | Auditoría global de invariantes `I1..I16` sobre muestra representativa de 51 tiles (`--muestra --experimental --comparar`, además de `--resumen`, `--huella`, `--solo` y `--guardar-base`). |
| `tools/red-vial/comparar.ts` / `comparar.test.ts` | Comparación automática contra línea base por invariante y top 5 de tiles con regresión (3/3 tests). |
| `tools/red-vial/base-clasico.json` / `base-experimental.json` | Líneas base congeladas de la muestra de 51 tiles (`gen=43`, fecha `2026-12-25`). |
| `tools/red-vial/tolerancias-comparacion.json` | Tolerancias por invariante (`I1..I16` y `puentes_imposibles`) usadas por `--comparar`. |
| `src/world/streaming/redVialAudit.ts` | Definición de invariantes `I1..I16` (solo lectura; no modificar). |
| `src/game3d/LabModeController.ts` | Controlador del Modo Laboratorio (cámara libre, toggle experimental, zoom mínimo `2.5 m`, `panSpeed` mínimo `4`). |
| `src/components/LabModeOverlay.tsx` | HUD del Modo Laboratorio y comparativa lado a lado Clásico vs Experimental. |
| `docs/aburra/ESTADO.md` | Registro histórico del estado del proyecto (sección «Algoritmo experimental temporal (Modo Laboratorio)» al final del archivo). |

---

## 4. Estado actual del algoritmo experimental

### Reglas activas (`experimental: true`)
1. **Cruces falsos:** elimina cruces de 2 patas en bordes de tile y continuaciones simples.
2. **Puentes y laderas:** ignora `yDm` elevado horneado en puentes, apoya extremos/puentes sin obstáculo en el terreno y evita levantar calles laterales o cruces sin obstáculo.
3. **Calzadas dobles:** reduce calzadas dobles paralelas de un sentido superpuestas.
4. **Bifurcaciones agudas:** detecta bifurcaciones agudas (`< 35°`) incluyendo vértices interiores y absorbe tramos cortos atrapados (`< 20 m`).
5. **Transiciones suaves y unión de aceras (`smoothSidewalkTransitions` en `aburraGeometry.ts`):**
   - Solo suprime quads interiores de corredor cuando **ambos** extremos son interiores (`&&`).
   - En esquinas mixtas (una calle con acera y otra sin acera) muy agudas (`arcLen < 1.5 m`, `gap < 60°`), omite astillas elevadas y cierra el bolsillo cóncavo a ras del asfalto (`evalEdgeY + 0.003` + sello de `0.18 m`). En esquinas mixtas cortas **no agudas** (`gap >= 60°`), emite una cuña ahusada desde el bordillo completo hasta `+0.003` en la punta sin acera y alinea `isAcuteMixedCornerAtLegSide` para evitar escalón vertical.
   - En esquinas mixtas normales, `emitTaperedCornerSidewalk` ahúsa ancho y altura progresivamente con `computeSmoothSidewalkCurbHeight` hasta quedar a ras; cuando el ribbon exterior se dobla o cruza (`ribbonWouldFold`), lo sustituye por un abanico simple anclado al extremo recto exterior (`o0`), y corrige el normal/winding de faldones exteriores (`fixOuterSkirtWinding`).
   - **Plano del cruce y ingleteado exterior en esquinas y conectores cortos:** en modo experimental, `emitCornerSidewalkFan` (`smoothCornerPlane = true`), `emitTaperedCornerSidewalk` (`evalOuterEdgeY`, acotado `±0.45 m`, cubriendo cuña corta, abanico anti-pliegue, cinta principal y triángulo de cruce radial), la tira curva no ahusada, los conectores cortos entre cruces y los extremos de tramos rectos adyacentes (`evalJuncOuterDelta` en `emitSideSegment`, blend suave en `<= 4.0 m`) alinean su borde exterior al plano del cruce (`evalJunctionSurfaceY`, acotado `±0.45 m`), y los abanicos de esquina no agudos (`gap >= 1.45 rad`) ingletean los cruces exteriores ligeramente adelantados (`u, v >= -0.75 * SIDEWALK_WIDTH_M`) en lugar de colapsar al punto medio. Esto evita triángulos muy inclinados con back-face culling en esquinas en pendiente (ej. `j_306269 c0` en `9_63 ↔ 8_63`, `0.000 m` en la costura) y escalones de ~24 cm entre aceras rectas y esquinas mixtas ahusadas (ej. `j_306292 c1/c2` y `j_306324` en `8_63`: `maxStep` `23.96 cm → 0.00 cm`, pasos `> 2 cm` en `8_63`: `14 → 7`, `I5` en 51 tiles: `13954 → 13316`, `-638`).
   - **Sin falsos ahusamientos al cortar contra vías/corredores o bifurcaciones:** `computeSidewalkSkipMasks` registra `leftSkipHitRoad`/`rightSkipHitRoad` (en modo `smoothSidewalkTransitions`) cuando un segmento se suprime por `hitsOtherRoad` o `corridorInfo`; `computeSideTaperArrays` evita tratar esos cortes (o extremos dentro de un polígono de cruce / otra calzada vehicular mediante `isInsideJunctionOrSidewalkRoad`) como finales expuestos. Además, `applyExperimentalBifurcationTrim` (`experimentalRoads.ts`) solo marca `leftInterior`/`rightInterior` cuando las calzadas realmente se superponen (`bestDist + 0.05 < sumHalf`), evitando huecos en bifurcaciones/esquinas no solapadas (en `9_63` `j_314612`, celdas faltantes `CLS=S & EXP!=S`: `210 → 26`).
   - **Sin quiebres laterales artificiales en extremos libres (`freeEndSnap.ts`):** en modo experimental, `extendFreeVehicularEnds` se ejecuta con `{ allowLateralFallback: false }` para no desviar extremos libres lateralmente (`57°–164°`) hacia el costado de vías paralelas o cercanas cuando el rayo frontal no impacta. Evita codos torcidos sin cruce real en `globalGraph` y cortes falsos de la vía receptora (en `9_63`: elimina el codo de `93°`/`7.12 m` de `1016483284` hacia `765487911` y el tramo roto de `3.9 m`, logrando `0` triángulos invertidos/inclinados y aceras continuas frente a `j_314612`; en 51 tiles: `I4` baja de `311.21` a `279.4 m²`, `-10.2%`).
   - **Empalme exacto contra vía vecina sin aceras:** `sampleMiteredEdgeHitOnSeg` intersecta el rayo lateral de la acera directamente contra la arista ingleteada renderizada de la vía vecina sin acera, igualando **XZ y altura Y** (error `< 0.3 mm`), junto con `pad = 0.0` / `segCapExt = 0.0` en `buildSidewalkClipIndex` (`tightSeam = true`) para eliminar rendijas verdes hacia el terreno.
6. **Preservación, propagación simétrica, bloqueo y continuidad fronteriza en tramos cortos (`roadJunctions.ts`):**
   - No descarta segmentos vehiculares cortos (`< 3.0 m`) sin cruce propio si ambos extremos tocan otra vía vehicular **o si un extremo cae en el borde del tile** (`preserveConnectedShortRuns` + `tileSizeM`).
   - Recorta y enlaza al corte exacto (`leg.cut`) las vías que cruzan desde el borde hacia el interior de un cruce perteneciente al tile vecino (`!j.ownedByTile`, `trimCrossBorderOverlaps`), evitando solapes y saltos en intersecciones partidas por el borde.
   - `bindShortConnectorContinuations` toma una instantánea previa antes de mutar enlaces para que pares de conectores cortos (`< 3.0 m`) entre dos cruces queden simétricos.
   - `applyJunctionTransitionsToProfiles` (`preserveLockedEndpoints`) atenúa los pesos aditivos virtuales frente a extremos reales y vuelve a fijar las cotas reales bloqueadas; `relockShortConnectorSeams` interpola linealmente el eje y bordes izquierdo/derecho sin inversión de peralte.
7. **Orientación correcta y marcas conformadas en cruces (`fixWinding` en `buildJunctionGeometryAndMarkings`) y faldones continuos de calzada/cruce (`smoothSkirts` en `appendConformedRoadRibbon`):**
   - Corrige el winding invertido en faldones de terraplén de intersecciones y en `roadMarkings`.
   - Conforma los vértices de cebras y líneas de pare a la calzada real (`sampleProfileDeckY`) en lugar del plano rígido del cruce, y omite marcas sobre conectores cortos entre cruces (`< 4.0 m` sin semáforo) o cuando no caben en la pata.
   - En modo experimental (`smoothSkirts = true` / `fixWinding = true`), deja de omitir el faldón de hombro en los tramos `i=0` / `i=count-2` que tocan un cruce (`touchJ`) y amplía la caída máxima de `ROAD_SKIRT_DROP_M = 0.40` a **`2.5 m`** tanto en vías como en cruces (manteniendo intactos `nearWallFn` y `leftInterior`/`rightInterior`). Elimina los cortes laterales junto a las intersecciones y las placas flotantes en laderas (ej. `560407400`/`j_306292` y `1306137620`/`1306137625`/`j_306334` en `8_63`).

8. **No sobrescribir bordes de tile con cruces virtuales al resolver accesos de puente (`bridgeSolver.ts`):**
   - En modo experimental (`experimental: true`), los dos re-bloqueos de extremo a cruce dentro de `solveBridgeProfilesFromApproaches` (incluido el bucle `relock` tras elevar cruces) comprueban `(bind.startVirtualDistM ?? 0) === 0` / `(bind.endVirtualDistM ?? 0) === 0`.
   - Impide que un acceso de puente con enlace virtual transfronterizo (`> 0 m` hasta un cruce ubicado en el tile vecino) copie las cotas del corte de pata remoto sobre el vértice del borde del tile. En `9_64 ↔ 9_65` (`Carrera 54` `392798640` junto a `j_315192`), elimina los escalones de **`24.13 cm`** y **`13.96 cm`** y la rendija verde en perspectiva (`0.00 cm` / `0.03 cm` de diferencia final); en 51 tiles baja **`I1`** de `40` a **`31`** (**`-22.5%`**).

9. **No emitir aceras, bordillos ni faldones de esquina dentro del propio polígono del cruce (`selfPoly` en `emitCornerSidewalkFan` de `aburraGeometry.ts`):**
   - En modo experimental (`smoothCornerPlane = true` / `smoothSidewalkTransitions = true`), `emitCornerSidewalkFan` recibe `selfPoly` (el propio polígono del cruce `j`), ya que `emitClippedSidewalkTopTri` ignora `ignoreJunctionIndex = ji` al recortar.
   - Si una esquina es aguda (`gap < 0.65 rad`) y cualquiera de las normales exteriores desplazadas `0.5 m` cae dentro de `selfPoly` (p. ej. patas paralelas/solapadas cuya normal se invierte hacia el asfalto del cruce), descarta la esquina completa. Además, omite triángulos del abanico cuyo centroide caiga dentro de `selfPoly`, evita emitir bordillos/faldones si `emitted === 0`, salta segmentos de bordillo cuya normal exterior `0.2 m` caiga dentro de `selfPoly` o `hitsRoadOrJunc(0.1)` y omite aristas de faldón exterior con punto medio dentro de `selfPoly`.
   - En `9_64` (`j_315192 c1`, `gap=9°`, patas paralelas `1308762946`/`1308762947`), elimina por completo la losa de acera de **`2.18 m²`**, el faldón diagonal y el bordillo vertical que cruzaban el centro del cruce (`0` triángulos de acera dentro de `j_315192`). En 51 tiles baja **`I3`** de `588.05` a **`215.7 m²`** (**`-63.3%`**), `I5` de `13318` a **`13113`** (`-205`), `I14` de `1607` a **`1565`** (`-42`) e `I2` de `42308` a **`42278`** (`-30`).

10. **Recorte recto, continuo y sin torsión de calzadas paralelas solapadas (`smoothTrim` en `trimOverlappingSameLayerCarriageways` de `roadCorridors.ts`):**
   - En modo experimental (`useExp = true`), `aburraGeometry.ts` ejecuta `trimOverlappingSameLayerCarriageways(..., 0.65, true, recomputeProfileNormals)` una sola vez (dejando el modo clásico con sus dos llamadas intactas).
   - Usa distancia perpendicular real a la recta del segmento vecino (en lugar de distancia euclídea al extremo recortado), divide proporcionalmente con `halfW` sin recortar más un micro-solape de **`+4 mm`** (elimina la grieta de `12 cm` del modo clásico `-0.06 m`), recorta también el borde interior enfrentado en extremos bloqueados de patas paralelas que comparten cruce (sincronizando `polyX`/`polyZ` y extremos de `corners` si ningún triángulo en `triIndices` invierte su orientación) y promedia simétricamente la cota `leftYs`/`rightYs` de la costura con `recomputeProfileNormals`.
   - En `9_64` (`1308762946` ↔ `1308762947`, `Calle 136 Sur`, `j_315185 ↔ j_315192`), elimina el serrucho/moño, la grieta central, la torsión transversal y los solapes z-fighting (`0` celdas con `>= 2` capas viales y `0` huecos en el raycast 3D de las filas `10..16`). En 51 tiles baja **`I4`** de `279.4` a **`257.09 m²`** (**`-8.0%`**), `I5` de `13113` a **`13091`** (`-22`) e `I3` de `215.7` a **`214.41 m²`**.

11. **Alineación completa de esquinas agudas escalonadas entre patas paralelas (`smoothTrim` en `roadCorridors.ts` + `fixWinding` en `aburraGeometry.ts`):**
    - En `trimOverlappingSameLayerCarriageways` (`smoothTrim = true`), los extremos escalonados de patas paralelas que comparten un cruce amplían su alcance longitudinal de `3.5 m` a `max(3.5, (halfW_i + halfW_j) * 1.4)` para recortar también el vértice de entrada desfasado; en las estaciones situadas sobre el cruce compartido (o dentro de la cuerda escalonada entre ambos cortes), la cota de la costura se fija exactamente al plano del cruce (`surfaceY + planeSlopeX*dx + planeSlopeZ*dz`) evitando escalones de ~`5 cm`.
    - Al mover un extremo de una esquina aguda (`gap < 0.65 rad`) en `syncJunctionVertex`, todos los vértices intermedios del arco (`corners[ci]` y sus correspondientes en `polyX`/`polyZ`) se alinean linealmente sobre la nueva cuerda recta compartida (permitiendo el colapso colineal de triángulos internos de la propia esquina sin aceptar inversiones de signo ni afectar triángulos exteriores).
    - En `buildJunctionGeometryAndMarkings` (`fixWinding = true`), se omiten los triángulos degenerados colineales (`|area2| < 1e-4`) y los faldones de terraplén cuya normal exterior `0.25 m` caiga dentro de una calzada vehicular adyacente al mismo nivel (`|jY - roadY| <= 1.2 m`).
    - En `9_64` (`j_315192 c1`, `1308762946` ↔ `1308762947`), elimina la aleta curva saliente (`poly[5..9]`), el ensanche diagonal en `k=0`, el escalón de **`+5.3 cm`** (`R` vs `J`), los faldones inferiores (`d=0.446 m`) y el solape z-fighting (`#=0`, `R&J>5mm=0`, `R&R=0`, `innerHoles=0`, `skirts=0`, `0` píxeles z-fighting en raycast 3D). En 51 tiles baja **`I5`** de `13091` a **`12944`** (**`-147`**), **`I3`** de `214.41` a **`212.16 m²`** (**`-2.25 m²`**), **`I2`** de `42277` a **`42261`** (`-16`), **`I14`** de `1569` a **`1556`** (`-13`) e **`I12`** de `146.2` a **`146.1 m²`**.

12. **No sobrescribir accesos de puente no elevados con la línea base de terreno crudo (`bridgeSolver.ts`):**
    - En `solveBridgeProfilesFromApproaches` (`experimental = true`), se añade `projectOntoSolvedEdgeSample` (que devuelve `y` y `groundY`). Como `solveBridgeGroupsInWorld` usa el terreno crudo (`sampleTerrainY + 0.15`) como `groundY` cuando los tiles vecinos no aportan `sampleFieldY`, los tramos de acceso sin elevación real de rampa (`y - groundY <= 0.05 m`) ahora se omiten y conservan el campo suavizado de 8 vecinos; entre `0.05` y `0.50 m` se aplica mezcla lineal hacia `sample.y`, y a partir de `>= 0.50 m` se aplica el valor completo de la rampa.
    - En `9_64 ↔ 9_65` (`Carrera 50` `1323551535`, ligada al puente `1323551536` a `128.5 m` dentro de `9_65`, fuera del margen `BRIDGE_TILE_MARGIN_M = 60 m` de `9_64`), elimina el escalón vertical de **`+53.8 cm`** en calzada y ambas aceras (**`0.04 cm`** final), el salto de terreno nivelado de `45.2 cm` (**`0.0 cm`** bajo calzada/aceras, **`7.2 cm`** junto al sendero), la brecha de la fila 8 en el raycast 3D (`0` huecos) y reduce el salto del sendero `1503819924` de `48.2 cm` a `12.05 cm`. En 51 tiles baja **`I1`** de `31` a **`29`** (`-2`), **`I5`** de `12944` a **`12939`** (`-5`), **`I9`** de `1558` a **`1555`** (`-3`) y sube **`I6`** a **`89.76%`** (`+0.13%`).

13. **Deduplicación de aceras paralelas `cls=5` solapadas con la acera procedural de vías `cls=1..3` (`buildDuplicateSidewalkChecker` + `appendFootpathRibbon` en `aburraGeometry.ts`):**
    - En modo experimental (`smoothSkirts = true`), se construye un índice espacial de segmentos vehiculares a nivel de suelo (`!isBridge && !tunnel && 1 <= roadClass <= 3`) y de polígonos separadores (`green`, `plazas`, `buildings`). `appendFootpathRibbon` suprime un segmento peatonal `cls=5` únicamente cuando se cumplen **todas** estas condiciones: (a) paralelo (`|dot| >= 0.88`, `~28.4°`), (b) solapa genuinamente la acera procedural de `SIDEWALK_WIDTH_M = 2.0 m` (`edgeGap = curbDist - 2.0 - fpHalfW <= -0.15 m`), (c) mismo nivel vertical (`|(roadY + 0.14) - fpY| <= 1.5 m`), (d) el punto medio entre el bordillo y el eje del sendero no cae en `green`, `plazas`, `buildings` ni `nearWallFn`, y (e) no es un sendero de parque bordeando el exterior (`!(curbDist > 1.5 && inGreen(mx, mz))`).
    - Además, una segunda pasada conservadora suprime giros cortos en chaflán (`segLen <= 3.5 m`) que queden **emparedados** entre dos segmentos paralelos ya suprimidos de la misma polilínea y sigan solapando la acera vehicular al mismo nivel sin separador, evitando dejar triángulos huérfanos en esquinas.
    - Preserva intactos los senderos perpendiculares/en ángulo (cruces, callejones), separados lateralmente (`edgeGap > -0.15 m`), en otro nivel de terraza (`> 1.5 m`) o separados por zonas verdes, plazas, edificios o muros de contención. Además evita violaciones de `I13` (los `footpaths` permanecen a `+0.03 m` del terreno sin elevarse a `sidewalkY`).
    - En `9_64 ↔ 9_65` (`Carrera 50` `1323551535`, vista en perspectiva `gen=29` donde `1503819924` aparecía como una segunda acera ~`50 cm` más baja): el raycast 3D pasa de `S=119, F=116` a **`S=131, F=0`**, manteniendo intactos los senderos realmente separados (`1512349999` en `9_64`: `8 → 8`, `1503819939` en `9_65`: `13 → 13`). En 51 tiles baja **`I13`** de `16414` a **`15091`** (**`-1323`, `-8.1%`**) sin regresiones en `I1..I12, I14..I16`.

14. **Transiciones suaves de altura en corredores paralelos en ladera y post-recorte de muros (`smoothTransitions` en `roadCorridors.ts` + `aburraGeometry.ts`):**
    - En modo experimental (`smoothTransitions = useExp`), `detectAndHarmonizeRoadCorridors` ya no aplica un salto binario `0 ↔ sharedBaseY` en los límites de corredor o bloqueo de borde (`20 m`): (a) evita forzar a una sola altura calzadas paralelas situadas en terrazas separadas (`|yA - yB| >= 3.5 m`, con transición cúbica suave entre `2.0` y `3.5 m`), (b) atenúa suavemente el desplazamiento `cur[k] - prof.ys[k]` sobre una ventana longitudinal de `32.0 m` (`edgeW`) hacia cualquier estación no emparejada o bloqueada por borde, y (c) solo suprime bordes interiores y emite medianas planas donde ambas calzadas armonizadas quedan a `<= 0.85 m` en altura (sin cintas verticales ni muros faltantes entre terrazas).
    - Tras `detectAndHarmonizeRoadCorridors` y las transiciones de cruces posteriores (`aburraGeometry.ts`), en modo experimental se ejecuta `applyLongitudinalSlopeChangeLimiter` (`160` pasadas, `ROAD_MAX_SLOPE_CHANGE_5M = 4%/5 m`, manteniendo `borderLock = 20 m` y extremos bloqueados) en toda vía vehicular no puente ni túnel. Además, `clampProfilesForMaxWallHeight` aumenta de `2` a **`64`** pasadas de suavizado longitudinal en modo experimental (`passes = smoothTransitions ? 64 : 2`).
    - En `10_60` / `10_59` (`Troncal de Occidente`, captura `gen=30`): `1391738160` baja de **`149.7%` (`4.64 m`/paso, `Δsl=149.7%`) → `19.6%` (`0.73 m`, `Δsl=2.6%`)**, `10_60 1391738161` de **`44.1%` → `18.8%` (`Δsl=3.6%`)**, `10_59 1391738161` de **`79.2%` → `18.2%` (`Δsl=4.7%`)**, y `10_60 1017072745` (`c4`) de **`197.4%` (`Δsl=63.0%`) → `91.8%` (`Δsl=5.2%`)**. En 51 tiles mejora **`I10`** (`18 → 7`, **`-61%`**), **`I6`** (`89.76% → 90.23%`), **`I4`** (`257.34 → 255.57 m²`), **`I7`** (`36 → 34`), **`I9`** (`1555 → 1524`), **`I13`** (`15091 → 15019`) e **`I15`** (`99.61% → 99.65%`); `I5` sube (`12939 → 13800`) porque las calzadas en terrazas separadas ahora conservan sus propias aceras exteriores en vez de suprimirlas hacia una mediana vertical.

15. **Límite de envolvente de terreno en el suavizado longitudinal y atenuación en borde del recorte de muros (`aburraGeometry.ts`):**
    - `applyLongitudinalSlopeChangeLimiter` admite cotas opcionales `[minYs, maxYs]` (default `null`, modo clásico idéntico byte a byte). En modo experimental (`useExp = true`), el limitador post-corredor de `160` pasadas acota cada estación a `±3.5 m` respecto al terreno crudo (sin alejar nunca más una estación que ya superaba ese margen).
    - En `clampProfilesForMaxWallHeight` (`smoothTransitions = true`), `bestAlpha` se atenúa con smoothstep entre `20 m` y `40 m` del borde del tile (evitando escalones bruscos junto al bloqueo de borde) y el suavizado posterior baja de `64` pasadas libres a `32` pasadas acotadas al mismo margen de `±3.5 m` respecto al terreno.
    - Evita que el limitador de curvatura `4%/5 m` hunda carreteras `-11 m` bajo la ladera o las eleve `+13 m` en el aire fabricando muros gigantes (`10_60`: `maxWallH` `16.53 m → 8.14 m`, `rwTris` `1920 → 800`, `-58%`; `10_61`: muros de relleno de `910056578` `14.7 m → <= 6.7 m`, muro oeste de `938694529` `36.1 m / 12.2 m` eliminado, `rwTris` `4390 → 2880`, `-34%`).

16. **Equilibrio minimax de muros y separador arterial en ladera (`GEOMETRY_GENERATOR_VERSION = 33`):** en `clampProfilesForMaxWallHeight`, `detectAndHarmonizeRoadCorridors` (`roadCorridors.ts`) y los limitadores post-corredor, aplica equilibrio minimax por exceso `cut`/`fill` para no hundir cruces ni estaciones hacia un pozo de corte, evalúa el desnivel con terreno crudo en pares arteriales (`cls <= 1`, `edgeDy <= 8.5 m`) y abre linealmente la holgura de terreno `±3.5 m` hacia cruces bloqueados.
17. **Equilibrio minimax más estricto en vías secundarias/locales sin ensuciar bordes (`aburraGeometry.ts`, `GEOMETRY_GENERATOR_VERSION = 34`):** mantiene los campos gaussianos `buildRoadHeightFields` puros y suaves (cero ruido de pendiente en bordes e `I1`), y en `clampProfilesForMaxWallHeight` (`smoothTransitions = true`) aplica `RETAINING_WALL_EXP_TARGET_HEIGHT_M = 4.0 m` totales (`3.0 m` visibles) únicamente a vías `roadClass >= 2` (y cruces conectados solo a `roadClass >= 2`), conservando `8.0 m` para arterias `roadClass <= 1`. Elimina trincheras curvas de doble muro en crestas y terrazas estrechas (`10_60`: `rwTris` `1460 → 470`, muros `8 → 3`, curva `910056576` `1350 → 330` vértices, relleno de `1497840402` eliminado; `10_61`: `rwTris` `1180 → 550`, muros `8 → 4`).
18. **Reconciliación de muros de corte contra el terreno nivelado real y saneamiento de aletas (`aburraGeometry.ts`, `GEOMETRY_GENERATOR_VERSION = 35`):** en modo experimental (`useExp = true`), `reconcileCutWallsWithGradedTerrain` se ejecuta tras `gradeTerrainHeightsUnderRoads` (y antes de `nearWallFn` para que faldones y aceras coincidan con los muros finales) y recorta la corona de cada muro `cut` a la altura real del terreno nivelado detrás (`d=0.5..3.5 m`, `+0.25 m`), descartando tramos donde ya no queda tierra elevada que contener (`< 1.0 m` sobre la calzada y `< 2.0 m` de escalón). Además, `buildRetainingWallsMeshFromPolylines` (`sanitizeWingWalls = useExp`) omite aletas (`wing walls`) cuya punta cae bajo la base de la vía (en `cut`) o bajo el pie del muro (en `fill`), y acota `tipBot`/`tipTop` para impedir aletas más altas que el propio muro (`+1.0 m`). También pasa `useExp` a `clampProfilesForMaxWallHeight` en el anillo medio. Elimina los muros exentos frente a `938694529` y las aletas de `11.9–31.8 m` (`10_61`: muros `4 → 2`, `rwTris` `550 → 250`, segmentos visibles en la captura `0`; `10_60`: muros `3 → 2`, `rwTris` `470 → 350`; en 51 tiles: `cutWalls` `68 → 2`, `downWings` `79 → 0`, `tallWings6` `110 → 23`, `tallWalls8` `26 → 13`, `I10` `6 → 4`).
19. **Preservación de accesos cortos a puente y transición suave de aceras y parapetos (`roadJunctions.ts` + `aburraGeometry.ts`, `GEOMETRY_GENERATOR_VERSION = 36`):** en modo experimental (`preserveConnectedShortRuns` / `smoothSkirts` / `smoothSidewalkTransitions`): (a) `splitAndTrimRoadsAtJunctions` añade `touchesBridgeEndpoint` (`<= 1.5 m`) a `keepConnected` para no eliminar tramos cortos (`< 3.0 m`) que conectan un cruce con un estribo de puente (cierra la brecha de `2.22 m` entre `j_314356` y `406657856` en `9_62`: `0.000 m` de hueco/escalón); (b) `hasContinuingSidewalkEndpoint` reconoce extremos de puente (`isBridge`, clases `1..3`) para no pellizcar la acera de tierra a `0.03 m / 0.001 m`, y `evalBridgeApproachWidthMul` ahúsa suavemente el ancho con `smoothstep01` de `2.0 m` a `1.16 m` (acera de puente `0.90 m` + parapeto `0.26 m`) manteniendo la altura completa de bordillo (`0.14 m`); (c) armoniza UV (`v = d/4`, `u = 0.225`) y color `(0.96, 0.94, 0.90)` de la acera del puente con la acera de tierra; (d) añade rampa suave de entrada al parapeto desde `0.14 m` hasta `0.85 m` en `<= 2.5 m` en extremos unidos (`bridgeJoinedStart`/`bridgeJoinedEnd`) y elimina la cuña asfáltica elevada `+0.03 m` redundante en empalmes rectos de puente (`dot < -0.92 && centerGap <= 0.35`, bajándola a `+0.005 m` en uniones angulares). En 51 tiles baja **`I8`** de `29` a **`14`** (**`-51.7%`**), **`I14`** de `1556` a **`1341`** (**`-13.8%`**), **`I2`** de `43314` a **`43184`** (`-130`) e **`I5`** de `13026` a **`12955`** (`-71`).
20. **Aislamiento de capas en corredores paralelos y transición suave de altura/ancho en empalmes encadenados de grado 2 (`roadCorridors.ts` + `aburraGeometry.ts`, `GEOMETRY_GENERATOR_VERSION = 37`):** en modo experimental (`smoothTransitions = useExp`): (a) `detectAndHarmonizeRoadCorridors` omite emparejar vías en distinto `layer` (`(pi.road.layer ?? 0) !== (pj.road.layer ?? 0)`), evitando que una rampa elevada `L=1` (`1497243848`) levante una arteria `L=0` (`1391736773`) `+1.12 m` sobre el terreno y sobre su continuación (`1497243844`); (b) `harmonizeChainedDegree2Transitions` (estrictamente interior al tile `< halfTile - 0.5`, extremos libres de grado 2 exacto `<= 0.35 m`, continuación recta `outDot <= -0.82` y `|Δy| <= 2.5 m`) iguala la cota central y peralte ponderados por ancho (desvaneciendo con `smoothstep01` en `<= 18 m` sin tocar cruces/bordes opuestos) y ahúsa suavemente la vía más ancha hacia el ancho de la más angosta en `<= 20 m` (`8.4 m → 14.0 m` progresivo sin escalón frontal). En `10_63`: `1497243844 ↔ 1391736773` baja de `1.12 m` a **`0.000 m`** (ancho `8.40 m` en `z=33` → `13.46 m` en `z=52`) y `1497243848 ↔ 661060553` baja de `1.07 m` a **`0.000 m`**. En 51 tiles baja **`I5`** de `12955` a **`12915`** (`-40`) e `I2` de `43184` a `43180`.

21. **Ingleteado exacto en empalmes de grado 2 ahusados y anchos reales en recorte/estrechamiento (`experimentalRoads.ts` + `roadCorridors.ts` + `aburraGeometry.ts`, `GEOMETRY_GENERATOR_VERSION = 38`):** en modo experimental: (a) `miterDegree2RoadSeams` compara los semianchos reales renderizados en el empalme (`aMagL/R` vs `bMagL/R`) en lugar de `pA.halfW` vs `pB.halfW`, permitiendo ingletear al bisector empalmes ahusados como `8.4 m → 14.0 m` sin escalón ni cuña saliente; (b) `resolveOverlappingDualCarriageways` y `trimOverlappingSameLayerCarriageways` (`smoothTrim`) usan snapshots simétricos de los anchos reales de borde (`origL`/`origR` y `oLMag`/`oRMag`) en lugar del `halfW` nominal; (c) `harmonizeChainedDegree2Transitions` acota el ahusamiento a `min(curMag, newHW)` sin sobre-encoger bordes ya recortados y limpia banderas `leftInterior`/`rightInterior` obsoletas solo en estaciones ahusadas que ahora tienen `> 0.35 m` de aire libre respecto a toda otra vía vehicular al mismo nivel. En `10_63`: bordes izquierdo/derecho y faldones `SKT_L`/`SKT_R` de `1497243844 ↔ 1391736773` coinciden a **`0.000 mm`**. En 51 tiles baja **`I4`** de `261.97` a **`249.01 m²`** (**`-12.96 m²`**), **`I3`** de `212.16` a **`211.94 m²`** e **`I14`** de `1341` a **`1336`**.
22. **Alineación independiente de bordes izquierdo/derecho e ingleteado de curvas mínimas en empalmes de grado 2 (`aburraGeometry.ts` + `experimentalRoads.ts`, `GEOMETRY_GENERATOR_VERSION = 39`):** en modo experimental: (a) `harmonizeChainedDegree2Transitions` (`applyEndTransition`) aplica primero el ahusamiento de ancho y luego desplaza `ys`, `leftYs` y `rightYs` de forma independiente hacia `targetY`, `targetLeftY` y `targetRightY` (en vez de sumar un `±extraBank` simétrico que dejaba el sesgo residual `0.5*(L+R) - ys` cuando un borde había sido aplanado hacia una mediana de corredor por `roadCorridors.ts`); (b) `miterDegree2RoadSeams` elimina el límite superior `alignDot > 0.9999` para que quiebres sutiles `< 1°` en calzadas anchas (p. ej. `0.34°` en `8.4 m`) también compartan vértices 3D idénticos sin rendija en cuña. En `10_63` `J3` (`661060564 ↔ 1497243846`): elimina el escalón vertical de **`17.8 cm`** y la rendija diagonal de **`3 cm`** (`0.000 mm` de diferencia, 2 vértices compartidos exactos y raycast 3D 100 % sólido). En 51 tiles baja **`I5`** de `12944` a **`12938`** (`-6`) sin regresiones en el resto de invariantes.
23. **Anchos reales simétricos en cruces de borde, limpieza de vértices rezagados tras corte y costura continua en bifurcaciones escalonadas (`roadJunctions.ts` + `roadCorridors.ts` + `aburraGeometry.ts`, `GEOMETRY_GENERATOR_VERSION = 40`):** en modo experimental (`useExp = true`): (a) `computeTileJunctionNetwork` recibe `neighborRoadSources` para fusionar los anchos reales `RenderRoad.widthM` entre el tile y sus vecinos de forma simétrica y dejar de inflar cruces de borde a `defaultRoadWidthForClass` (`11.0 m` vs `8.4 m` reales en `j_9846` de `10_62 ↔ 10_63`); (b) `splitAndTrimRoadsAtJunctions` (`dropPostCutStubVertices = true`) descarta vértices interiores rezagados detrás o de lado respecto al plano de corte del cruce (`ahead < 1.8 m` o quiebre lateral `< 4.5 m`), evitando doblar/torcer la calzada en horquilla al salir de un cruce (`661060564` al salir de `j_9931`); (c) `aburraGeometry.ts` ejecuta una sola pasada final `trimOverlappingSameLayerCarriageways(..., smoothTrim = true)` sin volver a abrir grietas con `resolveOverlappingDualCarriageways`, y `smoothTrim` recorta también bocas de cruce paralelas no compartidas sincronizando `polyX`/`polyZ`, baja el umbral `dot` de extremos escalonados de `0.90` a `0.80`, y acota los bordes en zona escalonada contra la cuerda de esquina post-recorte del cruce compartido para cerrar el hueco en cuña sin solapes ni faldones interiores. En `10_62`: `j_9846` queda en `[8.4, 4, 8.4]` idéntico en ambos tiles, desaparecen la deformación/torsión, los solapes masivos `R+R`/`R+J`, los faldones interiores y la cuña vacía `z=218..221`. En 51 tiles baja **`I3`** (`211.94 → 142.37 m²`, **`-32.8%`**), **`I5`** (`12938 → 12540`, **`-398`**), **`I2`** (`43187 → 43004`, **`-183`**) e **`I14`** (`1336 → 1141`, **`-14.6%`**).

24. **Preservación de calles reales en bifurcaciones agudas, recorte angular continuo, marcas sin pata huérfana y recorte de aceras contra quads ingleteados (`experimentalRoads.ts` + `roadCorridors.ts` + `aburraGeometry.ts`, `GEOMETRY_GENERATOR_VERSION = 41`):** en modo experimental: (a) `experimentalPreprocessRoads` acota la absorción de tramos atrapados estrictamente al morro real de solape (`d0, d1 <= noseDistM + 1.5` y `len <= reqSep + 1.0`, en lugar de `Math.max(28, noseDistM + 12)`), evitando borrar calles reales que conectan cruces ya separados como `406666820` (`16 m` en Parque Principal de Caldas, `9_63`); (b) `buildJunctionGeometryAndMarkings` (`fixWinding = true`) omite líneas de pare y cebras en patas sin calzada conectada (`!attached`) para que nunca floten sobre pasto; (c) `applyExperimentalBifurcationTrim` recibe `markInteriorOnly = true` desde `buildTileNearGeometryBundle` para no pre-encoger con `-0.1 m` ni distancia euclídea ingenua, dejando el recorte geométrico exclusivamente a `trimOverlappingSameLayerCarriageways(..., smoothTrim = true)`; (d) `smoothTrim` proyecta el recorte a lo largo del rayo real de desplazamiento (`projI`/`projJ`) para cerrar calzadas convergentes en ángulo (`25°`) o con cortes oblicuos sin abrir grietas diagonales (`1.01 m → 0 m`), comprueba también el solape vertical real de los bordes peraltados (`<= 1.6 m`) cuando los ejes superan `1.8 m` (sin mezclar cotas `seamY` entre niveles > `1.8 m`), y limita el acotado por cuerda de esquina escalonada a estaciones interiores (`k > 0 && k < count - 1`) para que los extremos de cruce no se bloqueen en su propia esquina sin recortar; (e) `buildSidewalkClipIndex` (`tightSeam = true`) inserta los dos triángulos CCW del quad real renderizado (`lOff`/`rOff`) en lugar de un rectángulo sin ingletear, eliminando solapes de acera sobre esquinas ingleteadas (`9_63` `I3`: `3.70 → 2.16 m²`, `I4`: `0.61 → 0.00 m²`, `ovRR=0`). En 51 tiles baja **`I3`** (`142.37 → 133.25 m²`, **`-6.4%`**), **`I14`** (`1141 → 978`, **`-14.3%`**) e **`I2`** (`43004 → 42964`, `-40`).

25. **Guarda anti-viaducto desbocado en el fallback de puentes `groundOrWaterOnly` (`experimental/elevacionPuentes.ts` + `bridgeSolver.ts`, `GEOMETRY_GENERATOR_VERSION = 43`):** en modo experimental (`tryFallbackToClassicBridgeSolutionExperimental`), cuando un puente sin cruce vial/férreo/puente inferior (`groundOrWaterOnly`) ya alcanza el gálibo mínimo de agua (`>= 1.50 m`), evita caer al fallback del solver clásico si este fabrica un viaducto desbocado por propagación de pendiente desde ladera (`maxClassicBridgeLift > Math.max(4.5, maxReqDeckLift + 3.0)`). Corrige la regresión de `1527720546` / `1527720547[2]` en `9_65` manteniendo `puentes_imposibles = 1`.

26. **Andenes de suelo desde la planta unificada (`experimental/andenesPlanta.ts`, `GEOMETRY_GENERATOR_VERSION = 44`, Paso 4 Parte B):** en modo experimental (`useExp = true`), `aburraGeometry.ts` llama a `buildPlantaUnificadaForTile` antes de generar aceras y construye los andenes de suelo con `buildAndenesFromPlanta(...).geometry` (fusionados con `bridgeSidewalks`), **sin invocar `buildSidewalksGeometryData`**. El modo clásico (`experimental: false`) sigue sin cambios.
    - **Regla geométrica (`clipper-lib`, enteros en mm, `PLANTA_SCALE = 1000`):** `andén = (ClipperOffset(eligibleAsphalt, sidewalkWidthM, jtMiter limit 1.25) - fullAsphalt) ∩ tileRect`. `eligibleAsphalt` agrupa `roadProfiles` de suelo (`!isBridge && !tunnel && 1 <= roadClass <= 3`) y `junctions` con pata elegible y sin autopista (`hasEligible && !hasMotorway`); `fullAsphalt` incluye la capa `suelo` de `plantaUnificada`, quads de suelo renderizados (`roadClass <= 4`), polígonos de `junctions` y vías de suelo de tiles vecinos (`cls 0..4`, **solo como máscara de resta**, nunca para generar andenes).
    - **Alturas, costuras y triangulación:** reutiliza únicamente las cotas calculadas por la etapa de elevación (sin modificar alturas de vías), deduplica candidatos por `ownerId`, registra cruces de **línea central** en los 4 bordes del tile (`recordEdgeSeamCrossings`) con mezcla `smoothstep` sobre `SW_SEAM_BLEND_DIST_M = 2.0 m` (exacta en `<= 0.04 m`), subdivide el polígono en celdas alineadas de `16 m` antes de `THREE.ShapeUtils.triangulateShape`, aplica volteo de diagonales largas de Lawson (`flipLongInteriorDiagonals`, hasta 4 pasadas en cuadriláteros estrictamente convexos), omite astillas colineales (`areaXZ < 0.01 && maxHeight < 0.03 m`) y emite bordillos/faldones solo sobre los anillos exteriores/huecos sin cortar en el borde del tile ni cerca de muros (`nearWallFn`).

### Planta unificada y reglas de aceras reemplazadas (`experimental: true`)
- **Activa en Paso 4, Parte B:** la generación de andenes de suelo desde la planta unificada (`src/world/streaming/experimental/andenesPlanta.ts`) reemplaza a `buildSidewalksGeometryData` en el camino experimental.
- **Reglas viejas de aceras desactivadas/reemplazadas en modo experimental** (al no llamarse `buildSidewalksGeometryData` cuando `useExp = true`):
  1. `buildSidewalkClipIndex` y `emitClippedSidewalkTopTri` (recorte por triángulo contra vías/cruces).
  2. Filtrado `selfPoly` en `emitCornerSidewalkFan` (regla #9).
  3. `emitCornerSidewalkFan` (abanicos de esquina ingleteados).
  4. `emitTaperedCornerSidewalk` y `isAcuteMixedCornerAtLegSide` (ahusamiento de esquinas mixtas).
  5. `sampleClampedSidewalkWidth` y `sampleMiteredEdgeHitOnSeg` (recorte/empalme por rayos Voronoi e ingleteado contra vías vecinas).
  6. `computeSideTaperArrays` y `evalTaperAtDist` (ahusamientos y tapas en extremos de tramo).
  7. `emitSideSegment`, `emitSidewalkQuadWithSkirts` y `emitSidewalkEndCap` (emisión de quads de acera por vía).
- **Reglas que se mantienen intactas (por alcance distinto):**
  - `computeSidewalkSkipMasks` sigue calculándose únicamente para alimentar `surfaceIndex` (`TileRoadSurfaceIndex`), no para `andenesPlanta.ts`.
  - `buildDuplicateSidewalkChecker` (`dupSidewalkFn`, regla #13) solo aplica a senderos peatonales `cls=5` en `appendFootpathRibbon` (no a aceras procedurales); se conserva para no empeorar `I13` (`15121`).
  - Los `bridgeSidewalks` se siguen fusionando sobre la malla de salida de `andenesPlanta`, lo que explica la mayor parte del residuo de `I3` (`15.07 m²`).

27. **Cierre de Paso 4 Parte B (`experimental/andenesPlanta.ts` + `aburraGeometry.ts`, `GEOMETRY_GENERATOR_VERSION = 45`):** cierra los pendientes de `gen=44` sin perder la mejora en `I3`, `I5` ni `I14`, manteniendo el modo clásico (`experimental: false`) idéntico:
    - **Continuidad en bordes (`I1: 47 → 34`):** `evalSidewalkY` usa `sampleSeamFieldY` (`sampleRoadHeightFieldY(fields, 2, lx, lz)`) de forma simétrica entre ambos tiles y solo recurre al cruce real de borde (`pickSeamY`) cuando la vía difiere en más de `4.0 m` respecto al campo suavizado (evitando acantilados en corredores elevados sin introducir ramas asimétricas); además `subdivideRingLocalM` alinea las estaciones de borde a `SW_SEAM_BORDER_GRID_M = 2.0 m`.
    - **Muros derivados del andén nuevo (`I10: 8 → 3`):** `alignAndClipWallsToFootprint` une las calzadas, cruces y polígonos de `andenesPlanta`, alinea los muros al borde exterior real y descarta tramos que cruzan el interior o quedan `< 8.0 m`. En `evalSidewalkY`, las vías no elegibles (`cls=4`) a más de `1.2 m` de desnivel respecto a la vía elegible más cercana ya no capturan la altura de la acera (evitando pliegues verticales en muros entre calles de distinto nivel como `24_36`).
    - **Casos visibles restaurados (`experimentalRoads.test.ts` `#6`, `#12`, `#15`):** se eliminó la resta de la cápsula no recortada de `plantaUnificada` (`#15`, hueco de pasto en `9_63`), se reutilizó `buildBridgeApproachSidewalkWidthMulFn` con máscara de cuña exterior para estribos de puente (`#12`, `9_62`) y se añadieron bandas ahusadas en esquinas mixtas con rampa suave de bordillo y máscara de bocas no elegibles (`#6`, `9_65`).

28. **Terreno rebajado contra las superficies finales y muestreador de bordes corregido (`experimental/terrenoPlanta.ts` + `roadSurfaceIndex.ts` + `aburraGeometry.ts`, `GEOMETRY_GENERATOR_VERSION = 46`, Paso 4 Parte D):** cierra **`I2 = 0`** sobre las `7 810 628` muestras (`borde: 0`) en modo experimental (`useExp = true`), sin regresiones ni cambios en el modo clásico (`enforceZeroClippingPostLift` conserva `legacyRawBorders = true`):
    - **Bug real de muestreo en bordes (`roadSurfaceIndex.ts`):** `sampleTerrainTriangleInPlace` y `sampleTerrainTriangleY` leían `rawHeightsY` en el anillo del borde (`r=0`, `r=srcN-1`, `c=0`, `c=srcN-1`) aunque `buildTileTerrainGeometryDataCore` sí renderiza `gradedHeightsY` en los bordes. Comprobado contra la malla real `bundle.terrain` antes de tocar código: en `22_20` `(-133.99, -249.72)`, `auditTY=304.422` vs `meshY=gradedTY=297.366` (`surf=298.503`); en `20_40` `(-46.31, 249.72)`, `auditTY=214.099` vs `meshY=gradedTY=212.981` (`surf=213.127`). De las `47 176` fallas de `I2`, `41 802` (`88.6%`) provenían de este desajuste de muestreo y `5 374` (`11.4%`) eran penetraciones reales (principalmente `22_33` con `3 820`, p. ej. `(233.43, -17.51)` `meshY=178.275` vs `surf=175.020`, `diff=+3.285 m` por `WATER_PROTECT_BUFFER_M = 15 m`; `16_34` con `547`, `10_63` con `545` y pico `+6.076 m` en `(-97.97, -128.16)`, y `24_36` con `157`). Ahora `sampleTerrainTriangleY` y `sampleTerrainTriangleInPlace` leen `gradedHeightsY` por defecto (`legacyRawBorders = false`) para coincidir exactamente con la malla renderizada.
    - **Regla del terreno (`experimental/terrenoPlanta.ts`):** `lowerTerrainUnderFinalSurfaces` corre **después** de finalizar `roads`, `junctionBuilt.geometry` y `sidewalks` (antes de construir `terrain`, `surfaceIndex`, `retainingWalls`, `water`, `green`, `plazas` y `props`). Recorta cada triángulo superior (`ny >= 0.7`) contra cada triángulo de terreno (`(a,d,b)` / `(b,d,e)`) y baja los vértices participantes con peso baricéntrico `> 1e-4` a `<= surfY - 0.055 m` (incluidos anillo de borde y riberas protegidas). Luego ejecuta hasta `32` pasadas de relajación **solo hacia abajo** en vértices interiores (sin cruzar muros ni alterar bordes) para no introducir saltos `> 4 m` (`rawDiff <= 4.0 && grDiff > 4.0`).

29. **Terreno rebajado bajo tableros de puente bajos y nueva métrica separada `I2 puentes` (`experimental/terrenoPlanta.ts` + `aburraGeometry.ts` + `redVialAudit.ts`, `GEOMETRY_GENERATOR_VERSION = 47`):** en modo experimental (`useExp = true`), `lowerTerrainUnderFinalSurfaces` recibe también `bridges` y aplica la misma holgura (`5.5 cm`) y regla simétrica de bordes a los triángulos superiores (`ny >= 0.7`) del tablero únicamente cuando `surfY - terrY <= 3.0 m` (`TERRAIN_BRIDGE_GROUND_THRESHOLD_M`) y `terrY > surfY - 0.055 m` — sin filtrar por `obs=0` (en `10_62`, el puente `661053288` tiene `obs=0` y una ladera que sube hasta `+4.73 m` sobre el borde del tablero; `278661152` tiene `obs=1` con `0.23–0.3 m` de terreno en un lateral) y **sin tocar** el terreno bajo puentes altos (`surfY - terrY > 3.0 m`).
    - **Qué mide `I2` y qué NO mide:** `I2` solo muestrea superficies a nivel del suelo (`roads`, `intersections`, `sidewalks`) cada `1 m` (terreno nunca a menos de `3 cm` por debajo). **No** mide tableros de puente (`bridges`). Para cubrirlos sin alterar `I2`, se añadió la métrica separada **`I2 puentes` (`i2_puentes`)** en `redVialAudit.ts`, `audit.ts`, `comparar.ts` y `tolerancias-comparacion.json` (`max_empeoramiento_abs: 0`, cualquier aumento = `PEOR`).

30. **Motor de decisión de desniveles — solo decisión, sin cambios geométricos (`experimental/decisionDesnivel.ts` + `labDiagnosticRenderer.ts`, `GEOMETRY_GENERATOR_VERSION = 47`):** módulo puro, determinista e invariante a bordes de tile (sin IDs de OSM ni coordenadas fijas) que decide en cada cruce vehicular a desnivel qué vía queda a nivel de calle (`0.0 m`), cuál se hunde (`-6.7 m`, `deprimido` / `tunel_o_capa_neg`) y cuál sube (`+6.7 m`, `elevado`):
    - **Reglas generales:** (1) si la vía superior vuelve a nivel de calle en menos de `(5.5 + 1.2) / 0.08 = 83.75 m` en cualquiera de los dos lados, queda a nivel (`0.0 m`) y la inferior se hunde (`-6.7 m`); (2) si tiene rampa suficiente en ambos lados, sube (`+6.7 m`); (3) si la inferior es `tunnel: true` o `layer < 0`, siempre se hunde; (4) `layer` solo ordena arriba/abajo y las alturas se encadenan por pasos de `6.7 m` (`5.5 m` gálibo + `1.2 m` tablero), evitando `+12 m` artificiales en pilas de tres niveles; (5) deduplicación y orden canónico en coordenadas de mundo para decisiones idénticas a ambos lados de un borde (`19_31` / `20_31`).
    - **Diagnóstico y tests:** visible en el panel de diagnóstico de Modo Laboratorio (`--- DESNIVELES DECISION ---`) solo cuando `experimentalRoads` está activo. Cubierto por `src/world/streaming/decisionDesnivel.test.ts` (puente corto `15 m`, viaducto largo, pila de 3 niveles, túnel/capa negativa, partición en borde y caso real de Rotonda Bulerías `19_31`/`20_31`). No altera ninguna geometría (`GEOMETRY_GENERATOR_VERSION` sigue en `47`).

### Último baseline y verificación actual (`gen=47`)
- **`GEOMETRY_GENERATOR_VERSION`:** `47` (`base-experimental.json` actualizado en `gen=47`, `base-clasico.json` en `gen=46` con `i2_puentes`: `I2 = 6579`, `I2 puentes = 1138`; experimental `gen=47` → `I2 = 0`, `I2 puentes = 0`, `I1 = 34`, `I3 = 20.46 m²`, `I4 = 246.16 m²`, `I5 = 5424`, `I6 = 90.13%`, `I7 = 15`, `I8 = 17`, `I9 = 1577`, `I10 = 3`, `I11 = 2`, `I12 = 145.08 m²`, `I13 = 15141`, `I14 = 259`, `I15 = 99.6%`, `I16 = 0%`, `puentes_imposibles = 1`).
- **Caso puntual `10_62` (fuera de `--muestra`):** pre-arreglo `I2 = 0`, `I2 puentes = 603 / 6444` (`worst: (-228.27, -117.68)`, `4.76 m` sobre el borde del tablero `661053288`; `278661152` hasta `0.23 m` cerca de `(52.9, 111.6)`); post-arreglo **`I2 = 0` (`80 766` muestras), `I2 puentes = 0` (`6 444` muestras, `borde: 0`)**.
- **Auditoría 51 tiles** (`npx tsx tools/red-vial/audit.ts --muestra --experimental --comparar`, **`SIN REGRESIONES`** frente a base `gen=47`; clásico `--huella` **idéntico** byte a byte: `bea21ae0ea33af00e7c8e27c87f6cd6ed0bbf5a132d5c1f68d9238a5462cdeb1`; experimental `--huella` **idéntico** tras `decisionDesnivel.ts`: `52a1e0f1c3268f9c20d67cb15dca3ee4e0960a2887b5eb68498686cc24a0bcab`).
- **Tests:** `terrenoPlanta.test.ts` **`6/6 PASS`**, `decisionDesnivel.test.ts` **`6/6 PASS`**, suite `src/world/streaming/*.test.ts tools/red-vial/*.test.ts` **`152/162 PASS`** (los mismos 10 fallos previos no relacionados).


---

## 5. Cómo leer una captura de Modo Laboratorio (`LAB DIAG`)

Cada imagen adjunta suele incluir una barra inferior oscura con:

- `tile=9_65` → tile exacto.
- `exp=1` → confirma que está activo el modo experimental.
- `gen=13` → versión del generador (`GEOMETRY_GENERATOR_VERSION`) para descartar tiles viejos en caché.
- `cam=(x,y,z) tgt=(x,y,z) dist=3.0m yaw=... pitch=... fov=... aspect=... vp=WxH` → cámara exacta con 2 decimales y óptica completa para reproducir el raycast 3D píxel por píxel.
- `tileCenter=(cx,cz) tgtLocal=(lx,lz)` → centro del tile y objetivo ya convertido a coordenadas locales.
- `nearJ=j_315640 c0 d=1.27m arc=0.91m gap=28° cls=4/3 mixed=1` → ID real del cruce del motor y metadatos de la esquina más cercana a `tgt` (cuando está disponible).
- `seam(r=3.0m): verts=... steps>5mm=... maxStep=...cm` → resumen instantáneo de saltos verticales de acera en la vecindad cercana de `tgt` (solo en capturas con `dist <= 35 m`).
- `VIAS VISIBLES` → `osmId`, clase (`cls=3` tiene acera `1..3`, `cls=4` no tiene acera), ancho (`w`), si tiene acera (`sw:LR` / `sw:--`), pendientes (`sl`, `raw`) y altura resuelta (`solY`).
- `CRUCES` → `J1`, `J2`, posición en mundo, patas y IDs conectados.

**Conversión mundo → local del tile:**

```ts
localX = worldX - center.tile.centerX;
localZ = worldZ - center.tile.centerZ;
```

*(Los vértices de `res.roads`, `res.intersections`, `res.sidewalks` y `res.terrain` están en **local XZ** e **Y de mundo**).*

---

## 6. Workflow exacto para cada nueva imagen / problema

Sigue este orden en cada turno:

1. **Inspeccionar la imagen** y extraer `tile`, `cam`, `tgt`, `dist`, `osmId` y el defecto visual exacto (hueco verde, escalón vertical, solape, curva rota, puente flotante, etc.).
2. **Reproducir el defecto en Node (sin adivinar):**
   - Ejecuta un script rápido con `npx tsx -e "..."` usando esta plantilla base para cargar el tile con sus 8 vecinos y construir `buildTileNearGeometryBundle(..., 'clasico', false, true)`:

```ts
import fs from 'node:fs';
import path from 'node:path';
import { buildTileNearGeometryBundle } from './src/world/streaming/aburraGeometry.ts';
import { decodeHeightBytes, decodeTileBytes } from './src/world/streaming/aburraReaders.ts';
import { createPackAwareFetchBytes } from './src/world/streaming/mapPacks.ts';
import { TileStreamer } from './src/world/streaming/TileStreamer.ts';

const TILE_KEY = '9_65'; // reemplazar por el tile de la captura
const [ix, iz] = TILE_KEY.split('_').map(Number);
const MAPS_ROOT = path.join(process.cwd(), 'public/maps/aburra');
const fetchRaw = async (url: string) => {
  const buf = fs.readFileSync(path.join(MAPS_ROOT, url.replace(/^\/maps\/aburra\//, '')));
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
};
const packFetch = createPackAwareFetchBytes(fetchRaw);

const streamer = new TileStreamer({ baseUrl: '/maps/aburra', preset: 'high', disableWorker: true, fetchBytes: fetchRaw });
const manifest = await streamer.loadManifest();
const graph = await streamer.loadGraph();
const samples = Math.round(manifest.tileSize / manifest.heightSpacing) + 1;
const load = async (k: string) => {
  if (!manifest.tiles[k]) return null;
  const [tb, hb] = await Promise.all([
    packFetch(`/maps/aburra/tiles/t_${k}.json.gz`),
    packFetch(`/maps/aburra/tiles/h_${k}.bin.gz`),
  ]);
  return { tile: await decodeTileBytes(tb), grid: await decodeHeightBytes(hb, samples, manifest.heightBase) };
};
const [center, north, south, west, east, nw, ne, sw, se] = await Promise.all([
  load(`${ix}_${iz}`), load(`${ix}_${iz - 1}`), load(`${ix}_${iz + 1}`),
  load(`${ix - 1}_${iz}`), load(`${ix + 1}_${iz}`), load(`${ix - 1}_${iz - 1}`),
  load(`${ix + 1}_${iz - 1}`), load(`${ix - 1}_${iz + 1}`), load(`${ix + 1}_${iz + 1}`),
]);
const neighbors = {
  north: north?.grid ?? null, south: south?.grid ?? null,
  west: west?.grid ?? null, east: east?.grid ?? null,
  nw: nw?.grid ?? null, ne: ne?.grid ?? null,
  sw: sw?.grid ?? null, se: se?.grid ?? null,
};
const neighborTiles = {
  north: north?.tile ?? null, south: south?.tile ?? null,
  west: west?.tile ?? null, east: east?.tile ?? null,
  nw: nw?.tile ?? null, ne: ne?.tile ?? null,
  sw: sw?.tile ?? null, se: se?.tile ?? null,
};

const res = buildTileNearGeometryBundle(
  center!.tile, center!.grid, manifest.tileSize, manifest.heightSpacing,
  neighbors, graph, neighborTiles, null, 'clasico', false, true
);
```

   - **Diagnósticos recomendados según el tipo de fallo:**
     - **Hueco donde se ve terreno verde:** haz un **raycast 3D** con `cam` y `tgt` reales (`FrontSide`, culling `dot(n, d) >= 0`) contra `terrain`, `roads`, `intersections` y `sidewalks` para identificar el punto exacto donde el rayo atraviesa la rendija. También puedes dibujar un mapa ASCII cenital filtrando superficies superiores reales con **`ny > 0.85`** (no `ny > 0.5`, porque eso confunde faldas/skirts laterales con la calzada).
     - **Escalón o desconexión entre aceras:** agrupa vértices superiores (`ny > 0.7`) por `(x, z)` redondeado a `1 cm` y busca diferencias de `Y > 5 mm`.
     - **Unión de cruce / esquina:** inspecciona `res.junctions` (`legs`, `corners`, `evalJunctionSurfaceY`).
3. **Diseñar el fix general** dentro de `aburraGeometry.ts` o `experimentalRoads.ts`, **siempre condicionado a `smoothSidewalkTransitions` / `experimental: true`**.
4. **Invalidar caché de geometría:** incrementa `GEOMETRY_GENERATOR_VERSION` en `src/world/streaming/geometryCache.ts`.
5. **Re-verificar el caso exacto** con el mismo script de inspección/raycast y comprobar numéricamente que el gap/escalón desapareció (idealmente `< 1 mm`).
6. **Correr auditoría de 51 tiles contra la línea base:**
   ```bash
   npx tsx tools/red-vial/audit.ts --muestra --experimental --comparar
   ```
   Verificar que el veredicto sea `SIN REGRESIONES` (código de salida `0`). Si reporta `REGRESIONES`, corregir antes de cerrar o justificar explícitamente en `docs/aburra/ESTADO.md`. Solo actualizar la línea base (`--guardar-base`) cuando el usuario lo pida.
7. **Correr todos los tests de `src/world/streaming` y `tools/red-vial`:**
   ```bash
   npx tsx --test src/world/streaming/*.test.ts tools/red-vial/*.test.ts
   ```
   Confirmar que **ningún test que pasaba falle** (baseline actual: **128/138 PASS**, con `experimentalRoads.test.ts` 15/15 y `comparar.test.ts` 3/3; los mismos 10 fallos previos conocidos no deben aumentar).
8. **Actualizar `docs/aburra/ESTADO.md`** (resumen de la nueva regla, versión de `GEOMETRY_GENERATOR_VERSION` y números de auditoría actualizados) y también actualizar el baseline de la sección 4 de este archivo `algoritmovias.md` si cambió de forma relevante.
9. **Verificar build y tipos** antes de responder:
   - Ejecutar compilación (`npm run build` / `compile_applet`) y lint (`tsc --noEmit` / `lint_applet`) juntos.
10. **Responder al usuario en español**, en 2–3 frases claras explicando qué causa tenía el fallo, qué regla general se agregó y que recargue la vista para ver el cambio.

---

## 7. Errores frecuentes a evitar

- **Usar `ny > 0.5` al mapear superficies superiores:** captura faldas/skirts inclinadas bajo tierra y hace creer que una zona está cubierta o solapada cuando no lo está. Usa `ny > 0.85`.
- **Confiar solo en una vista cenital 2D:** una grieta de `2 cm × 7 cm` en ángulo rasante (`pitch ~ 0.5`) casi no aparece vista desde arriba, pero se ve enorme en perspectiva. Usa siempre raycast 3D desde `cam → tgt`.
- **Dejar rendijas por usar el eje central en lugar del borde ingleteado:** las vías tienen esquinas ingleteadas (`lOffX/Z`, `rOffX/Z`); al empalmar una acera contra una vía vecina, proyecta sobre el **segmento de borde real renderizado**, no sobre el eje central.
- **No incrementar `GEOMETRY_GENERATOR_VERSION`:** el navegador seguirá mostrando el tile viejo cacheado en IndexedDB aunque el código ya esté corregido.
- **Romper el modo clásico:** cualquier cambio compartido en `aburraGeometry.ts` debe llevar parámetro opcional con default `false` (ej. `flatOuterY = false`, `smoothSidewalkTransitions = false`).
