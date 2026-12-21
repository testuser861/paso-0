# Estado del proyecto Valle de Aburrá

## Fundación
- [x] F0 Documentos y CI
- [x] F1 Menú nuevo (solo título, carga al elegir)
- [x] F2 MapDefinition
- [x] F3 Horneado por regiones
- [x] F4 Streaming de datos
- [ ] F5 Streaming visual, física y población
- [ ] F6 Integración del Valle y habilitación

## Regiones
Ver docs/aburra/regions.json ("horneada" la llena el workflow, "integrada" la llena la IA).
- [x] `caldas` horneada (2026-12-21): 261 tiles, 3448 edificios, 246.78 km de vías, 70 puentes, 4 túneles, 9.47 MB, grafo 90.6% conectado (por calles cortadas en el borde de la región). Pendiente de integración.

## Siguiente paso
F5 Streaming visual, física y población

## Entregas pendientes
(ninguna)

## Decisiones
- `tools/bake-aburra/osmClient.ts` se modificó a mano: servidores `overpass.osm.lat`, `overpass.private.coffee` y `overpass-api.de` con rotación en cada fallo, 9 intentos con espera creciente y mensajes de error legibles.
- `.github/workflows/bake-aburra.yml` guarda la caché aunque falle y tiene 120 minutos de límite.
- F4 implementado en `src/world/streaming/` (`types.ts`, `gzip.ts`, `aburraReaders.ts`, `aburraGraph.ts`, `tileWorker.ts`, `TileStreamer.ts`, `index.ts`, `streaming.test.ts`) sin renderizado: `DecompressionStream('gzip')` solo cuando la cabecera es `0x1f 0x8b`; `heightsY` en metros de juego (`altitud - heightBase`) y `graph.y` fiel al binario (altitud en metros); buffers Transferables deduplicados en `tileWorker.ts`; A* con heap binario sobre arreglos tipados con sellos uint32 sin limpiar arreglos ni usar `Map` de strings.

## Problemas conocidos
- El `manifest.json` tiene el municipio `"caldas"` duplicado con `"Caldas"` y un barrio con nombre vacío.

## Mediciones de rendimiento
(ninguna)
