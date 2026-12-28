# Sistema de Túneles y Pasos a Desnivel (Modo Experimental) — Cola de Pasos

Este archivo es la **única fuente de verdad** para implementar las **Fases 1, 2, 3, 4 y 5** del sistema de túneles **y corregir las causas raíz de los pasos a desnivel / deprimidos** (incluyendo falsos `layer < 0` en ladera y soterrados `cls=0`) en el generador **experimental** (sin re-hornear `public/maps/aburra/`).

Está diseñado para ejecutarse **paso a paso** incluso desde una **cuenta o sesión nueva sin historial previo**.

---

## Protocolo automático al recibir `"continuar tuneles"`

Cuando el usuario escriba `continuar tuneles` (o `lee docs/aburra/tuneles/ESTADO.md y ejecuta: continuar tuneles`):

1. **Lee solo este archivo primero** (`docs/aburra/tuneles/ESTADO.md`). No leas todo `algoritmovias.md` ni `docs/aburra/ESTADO.md` completo.
2. **Comprueba `siguiente_paso` vs `total_pasos`** en el bloque `Estado actual`:
   - Si `siguiente_paso > total_pasos` (todos los pasos `[x]`), **no modifiques ningún archivo** y responde exactamente:
     > Ya está listo el sistema de túneles.
3. **Si hay un paso pendiente:**
   - Lee **únicamente** el archivo `docs/aburra/tuneles/pasos/XX.md` correspondiente a `siguiente_paso`.
   - Ejecuta **solo ese paso** (no adelantes el siguiente).
   - Corre **solo** las pruebas/comprobaciones indicadas en ese paso (ahorra créditos y contexto).
   - Actualiza este archivo (`docs/aburra/tuneles/ESTADO.md`):
     - Marca `[x]` el paso completado en la tabla.
     - Incrementa `siguiente_paso` en `+1` (o ponlo en `19` si ya terminó el `18`).
     - Añade una línea breve al **Registro** al final (fecha, paso, archivos clave, resultado de tests).
4. **Respuesta final al usuario (en español, breve y clara):**
   - Di qué paso se completó, **en qué paso vamos** (ej. `Paso 13/18 completado`), **cuántos faltan** (ej. `Faltan 5 pasos`), y recuerda escribir `continuar tuneles` para seguir.
   - Si acabas de terminar el paso `18/18`, cierra indicando que **el sistema de túneles ya está listo** (y que si vuelve a escribir `continuar tuneles` se lo confirmarás).

---

## Estado actual

- `siguiente_paso`: **13**
- `total_pasos`: **18**
- `fase_actual`: **Fase 5A (Falsos deprimidos en ladera y túneles cls=0)**

---

## Reglas innegociables (aplican a todos los pasos)

1. **Solo modo experimental** (`experimental: true`). El modo clásico (`experimental: false`) debe quedar **idéntico byte a byte** (huella exacta: `bea21ae0ea33af00e7c8e27c87f6cd6ed0bbf5a132d5c1f68d9238a5462cdeb1`).
2. **Reglas generales únicamente.** Prohibido hardcodear IDs de OSM (`osmId`), IDs de cruces o coordenadas específicas en código de producción.
3. **No tocar:** `src/world/streaming/redVialAudit.ts`, `tools/red-vial/umbrales.json`, `tools/red-vial/base-*.json`, ni `public/maps/aburra/` (sin re-bake).
4. **Simetría en bordes de tile:** cualquier cadena, depresión o perfil debe resolverse en espacio mundo usando el grafo extendido de vecinos.
5. **Invalidar caché de geometría:** incrementar `GEOMETRY_GENERATOR_VERSION` en `src/world/streaming/geometryCache.ts` solo en los pasos que alteren geometría o formato serializado (`04`, `05`, `06`, `09`, y `10` si cambia serialización).
6. **Presupuesto ligero:** mantén cada paso enfocado en los 1–2 archivos indicados; usa `grep` o rangos de líneas puntuales antes de editar archivos grandes como `aburraGeometry.ts` o `bridgeSolver.ts`.

---

## Diagnóstico raíz verificado (por qué Bulerías funcionó «a medias» y otros casos fallan)

1. **Las depresiones dependen de que exista un grupo de puente (`bridgeSolver.ts:3880–3897` y `2931–2978`):** `desnivelDepByOsm` se recolecta recorriendo **solo `solvedGroups`** (puentes `bridge: true`). Si una vía superior a nivel (`layer=0`, sin `bridge: true`) cruza sobre una vía `layer=-1`, o si el cruce no se emparejó con un `rawGroup`, **la vía inferior nunca se hunde**.
2. **La solución de tablero `a_nivel` depende de glorietas circulares (`bridgeSolver.ts:2051`):** solo fija cotas suaves de anillo cuando `roundaboutRing` existe (detector circular cerrado en `decisionDesnivel.ts:991–998`, radio 10–68 m, aspecto `<= 1.65`). En deprimidos rectos, cruces en T/cruz o glorietas irregulares, `roundaboutRing` es `undefined`.
3. **`skipLowerOsmIds` y `protectedSegs` se evalúan a grano grueso (`osmId` completo / bbox):**
   - `bridgeSolver.ts:2958–2971` agrega `lowerOsmIds` enteros a `skipLowerOsmIds`, así que un puente deja de pedir gálibo aunque un tramo concreto de la vía inferior **no haya bajado**.
   - `elevacionPuentes.ts:757–800` protege (`protectedSegs`) cualquier segmento cuyo `osmId + layer` + bbox solape con un nodo `pinnedGround` o toque un estribo `a_nivel`, impidiendo que baje.
4. **Sin verificación post-resolución de colisión real:** una vez resueltas las cotas finales del puente y de la vía inferior, nadie comprueba `upperFinalY - lowerFinalY >= clearance`. Resultado: puentes que atraviesan la calzada inferior o flotan innecesariamente (ej. en Bulerías `19_31`, `972130363` queda en `187.2→184.8 m` mientras `972130362` queda en `192.2→193.3 m`).
5. **Los túneles cerrados (`tunnel: true`) están excluidos de ambos motores:** `elevacionPuentes.ts:804`, `bridgeSolver.ts:1407` y `3902`, y `aburraGeometry.ts` (`if (r.tunnel) continue`).
6. **Hallazgo real en 76 tiles (`base-clasico.json`):** `tunnel: true` = 3 tramos (en `17_35`, 2 vehiculares `cls=4, layer=-1, w=4m` tipo rampas/parqueadero + 1 peatonal `cls=5`); `layer < 0 && !tunnel` = 19 tramos (5 vehiculares `cls=3`). En `docs/aburra/auditoria/2026-12-27-experimental.json` (`gen=69`), las 10 violaciones `I7 tunel` están todas en `17_35`.
7. **Falsos `tunel_o_capa_neg` en ladera (`tile_31_19`, `Carrera 22A` / `Carrera 23`, GPS `6.291811, -75.538132`):** Google Street View confirma que es una calle normal en pendiente empinada sin túnel ni deprimido. Sin embargo, `decisionDesnivel.ts:727,754,866` marca `hasTunnelOrNegLayer` y fuerza `tunel_o_capa_neg` (`HUNDE(-6.7m)`) para cualquier `layer < 0` aunque `tunnel === false`, generando 5 falsos desniveles y hundimientos artificiales (`56022684` `Δ-19.4 m`, `1410820980` `cls=5` `Δ-12.5 m`).
8. **Autopistas `cls=0` excluidas de `vehicular_tunnel` (`tuneles.ts:122`):** `classifyUndergroundRoad` solo admite `roadClass >= 1 && roadClass <= 3`, por lo que soterrados reales `cls=0` (como **Parques del Río** `331 m` y **Túnel de Occidente** `641 m`) caen en `pedestrian_tunnel` y no se construyen como túnel vehicular.

---

## Tabla de pasos (Fases 1–5 + correcciones raíz de desniveles y ladera)

| # | Estado | Fase | Archivo de prompt | Objetivo corto |
| :-: | :-: | :---: | --- | --- |
| 1 | `[x]` | 1A | `pasos/01.md` | Clasificador y cadenas contiguas de túneles (`tuneles.ts` + tests) |
| 2 | `[x]` | 1B | `pasos/02.md` | Detección de portales reales y tangentes de entrada (sin falsos portales) |
| 3 | `[x]` | 2A | `pasos/03.md` | Solver de perfil vertical continuo de túneles (rampa `<= 12%`, gálibo `>= 6.0 m`) |
| 4 | `[x]` | 2B | `pasos/04.md` | Desacoplar `desnivelDepByOsm` de `solvedGroups` (toda vía `hunde` se deprime) |
| 5 | `[x]` | 2C | `pasos/05.md` | `protectedSegs` y `skipLower` por tramo/cruce (no por `osmId` completo) |
| 6 | `[x]` | 2D | `pasos/06.md` | Regla general `a_nivel` + guarda post-resolución de gálibo real (anti-colisión/flotante) |
| 7 | `[x]` | 2E | `pasos/07.md` | Integrar `solveTileTunnelsExperimental` (separar `tunnel: true` de `open_depressed`) |
| 8 | `[x]` | 3A | `pasos/08.md` | Builder puro de portales rotados y tubo/bóveda interior (`tunelesGeometria.ts`) |
| 9 | `[x]` | 3B | `pasos/09.md` | Cablear geometría en `aburraGeometry.ts` + boca de terreno + bump versión |
| 10 | `[x]` | 4A | `pasos/10.md` | Indexar piso de túnel en `roadSurfaceIndex.ts` (prioridad por `refY`) |
| 11 | `[x]` | 4B | `pasos/11.md` | Ajuste mínimo de cámara, colisión y legibilidad interior en runtime |
| 12 | `[x]` | Cierre | `pasos/12.md` | Verificación final, auditoría `--comparar`, registro en `algoritmovias.md` |
| 13 | `[ ]` | 5A | `pasos/13.md` | Diagnóstico cuantitativo de falsos `layer < 0` en ladera (`31_19`) y túneles `cls=0` |
| 14 | `[ ]` | 5B | `pasos/14.md` | Regla general anti-falsos `tunel_o_capa_neg` en `decisionDesnivel.ts` + tests |
| 15 | `[ ]` | 5C | `pasos/15.md` | Cablear relieve / evitar excavación artificial en ladera (`elevacionPuentes.ts`) + versión |
| 16 | `[ ]` | 5D | `pasos/16.md` | Incluir autopistas `roadClass === 0` en `vehicular_tunnel` (`tuneles.ts`) + tests |
| 17 | `[ ]` | 5E | `pasos/17.md` | Depurar lista de teletransportes reales en `aburraConfig.ts` (quitar `tp_cra22a`) |
| 18 | `[ ]` | Cierre F5 | `pasos/18.md` | Verificación final F5, `31_19` + `cls=0`, auditoría `--comparar` y `algoritmovias.md` |

---

## Registro de pasos completados

- `2026-12-26` · Paso 1/12 (`1A`) · Creados `src/world/streaming/experimental/tuneles.ts` y `src/world/streaming/tuneles.test.ts` · `tuneles.test.ts` 6/6 PASS, `tsc --noEmit` 0 errores.
- `2026-12-26` · Paso 2/12 (`1B`) · Añadido `detectTunnelPortals` + `TunnelPortal` en `tuneles.ts` y tests en `tuneles.test.ts` · `tuneles.test.ts` 9/9 PASS.
- `2026-12-26` · Paso 3/12 (`2A`) · Añadidos `solveTunnelChainProfile` y `sampleSolvedTunnelY` (proyección simétrica L-Lipschitz `<= 12%`, gálibo `>= 6.0 m`) · `tuneles.test.ts` 14/14 PASS.
- `2026-12-27` · Paso 4/12 (`2B`) · Desacoplado `desnivelDepByOsm` de `solvedGroups` en `bridgeSolver.ts` (`solveBridgeGroupsAndDepressedInternal` + `worldDepressedRes`), `GEOMETRY_GENERATOR_VERSION` `69 → 70` y test sintético `layer=0` sobre `layer=-1` sin puente en `decisionDesnivel.test.ts` · `tsc --noEmit` 0 errores, huella clásica PASS, `decisionDesnivel.test.ts` 20/22 PASS (nuevo test PASS; 2 fallos preexistentes ajenos al paso: `972130364` `14.1%` con exactamente los mismos 6 `edgeKey` `sgDep === worldDep`, y `gen 51` `polyEdgeIsLeg` reemplazado por `polyEdgeIsCutOverLowerRoad` en `topologiaCruces.ts`).
- `2026-12-27` · Paso 5/12 (`2C`) · Refinado `protectedSegs`/`aNivelBridgeAbutments` por tramo, plano y dirección en `elevacionPuentes.ts`, sustituido `skipLowerOsmIds` por `skipLowerCrossings` espacial en `bridgeSolver.ts`, `GEOMETRY_GENERATOR_VERSION` `70 → 71` y test sintético en `decisionDesnivel.test.ts` · `tsc --noEmit` 0 errores, huella clásica PASS, `bridgeSolverExperimental.test.ts` PASS, nuevo test `paso 5 tuneles` PASS (mismos 2 fallos preexistentes en `decisionDesnivel.test.ts`).
- `2026-12-27` · Paso 6/12 (`2D`) · Generalizado anclaje `a_nivel` fuera de fosas excavadas (no glorietas), preservados roles/offsets por nodo en grupos mixtos y añadida guarda post-resolución `applyPostResolutionGapGuard` (`gap < 5.5 m` → eleva mínimamente o `gap_insuficiente`; re-asienta `a_nivel` flotante `> 7.5 m`) en `bridgeSolver.ts`, `GEOMETRY_GENERATOR_VERSION` `71 → 72`, y tests sintéticos `g)`/`h)` en `bridgeSolverExperimental.test.ts` · `bridgeSolverExperimental.test.ts` 8/8 PASS, `decisionDesnivel.test.ts` 21/23 PASS (mismos 2 fallos preexistentes), huella clásica test #1 PASS, `tsc --noEmit` 0 errores.
- `2026-12-27` · Paso 7/12 (`2E`) · Creado y exportado `solveTileTunnelsExperimental` en `src/world/streaming/experimental/tuneles.ts` (separando `vehicular_tunnel` de `ramp_or_parking_tunnel`, `pedestrian_tunnel` y `open_depressed` con simetría de borde), excluido `s.isTunnel` de `hundeNodeBySeg`/trincheras abiertas en `elevacionPuentes.ts`, y añadido test de integración de 2 tiles vecinos en `tuneles.test.ts` · `tuneles.test.ts` 15/15 PASS, `decisionDesnivel.test.ts` 21/23 PASS (mismos 2 fallos preexistentes).
- `2026-12-27` · Paso 8/12 (`3A`) · Creados `src/world/streaming/experimental/tunelesGeometria.ts` (`buildTunnelGeometryExperimental`: portales rotados según `(dirX, dirZ)`/`(rightX, rightZ)` con pilares, dintel+visera y aletas; tubo recortado con Liang-Barsky, piso + `floorQuads`, bordillos, banda lateral clara, muros hacia adentro y bóveda de 3 facetas `>= 5.0 m`) y `src/world/streaming/tunelesGeometria.test.ts` · `tunelesGeometria.test.ts` 3/3 PASS.
- `2026-12-27` · Paso 9/12 (`3B`) · Cableados `solveTileTunnelsExperimental`, `buildTunnelGeometryExperimental` y `lowerTerrainAtTunnelPortalsExperimental` (boca exterior suave sin hundir el interior) bajo `if (useExp)` en `aburraGeometry.ts`, omitidas las cajas primitivas de portales resueltos, mezclados `portalAndShellGeometry` en `finalTunnelPortals` y `floorGeometry` en `finalRoads` (reteniendo `tunnelFloorQuads` local para Paso 10), `GEOMETRY_GENERATOR_VERSION` `72 → 73`, y añadido test en `tunelesGeometria.test.ts` · `tuneles.test.ts` + `tunelesGeometria.test.ts` 19/19 PASS, huella clásica test #1 PASS, `tsc --noEmit` 0 errores.
- `2026-12-27` · Paso 10/12 (`4A`) · Añadido `extraTunnelQuads` opcional (bit libre `SURFACE_META_TUNNEL_BIT = 32` en `meta`, formato serializado intacto) en `roadSurfaceIndex.ts` para resolver piso subterráneo por `refY` sin secuestrar terreno/spawns de superficie, cableado `tunnelFloorQuads` desde `aburraGeometry.ts` bajo `useExp`, y añadido test unitario con roundtrip de serialización en `tuneles.test.ts` · `tuneles.test.ts` 16/16 PASS, `tsc --noEmit` 0 errores.
- `2026-12-27` · Paso 11/12 (`4B`) · Pasado `refY` (`state.smoothTargetY`) a `groundHeightFn` en `src/game/camera.ts` evitando que el clamp de suelo empuje la cámara sobre el techo de túneles, pasado `v.bodyY` a las sondas laterales de bordillo en `src/game/physics.ts` (sin `Math.max(roadY, terrainY)`), y confirmada legibilidad interior en `aburraWorldMaterials.ts` (`vertexColors: true`, `vertexAoIndirectBoost: 0.42`, `shadowSide = DoubleSide`, sin luces extra) · `motoPhysics.test.ts` + `zTargetCamera.test.ts` 18/18 PASS, `tsc --noEmit` 0 errores, `compile_applet` + `lint_applet` PASS.
- `2026-12-27` · Paso 12/12 (`Cierre`) · Documentado `gen=73` en `algoritmovias.md`; verificados tests clave (`tuneles` + `tunelesGeometria` + `bridgeSolverExperimental` + `motoPhysics` **42/42 PASS**, `experimentalRoads` **15/15 PASS**, `decisionDesnivel` **21/23 PASS** con mismos 2 fallos preexistentes), huella clásica exacta **`bea21ae0ea33af00e7c8e27c87f6cd6ed0bbf5a132d5c1f68d9238a5462cdeb1`**, `compile_applet` + `lint_applet` **PASS** y auditoría 51 tiles (`I7: 15→13` con 10 `tunel` previos de `17_35` `cls=4`/`cls=5`, `I8: 17→13`, `I15: 99.62%`, `I14: 266` con `0` NaN/normales invertidas, `puentes_imposibles: 3` vs base `gen=47`).
