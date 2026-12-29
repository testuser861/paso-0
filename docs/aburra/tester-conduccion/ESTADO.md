# Estado — Tester de Conducción Inteligente

Total: **42 lotes** · **2168 tiles** (rango por lote: 34–61 tiles).
Mapa de lotes: `docs/aburra/tester-conduccion/lotes.json` · Cobertura visual: `docs/aburra/tester-conduccion/cobertura.json` · Hallazgos: `docs/aburra/tester-conduccion/hallazgos/<lote>.json`.
**Progreso actual:** **5 / 42 lotes** · **234 / 2168 tiles** · Siguiente: **L06**.

## Protocolo automático al recibir "testea conducción"

1. Leer `docs/aburra/tester-conduccion/lotes.json` (o `cobertura.json` / este archivo) para comprobar si queda algún lote con `estado !== "escaneado"`.
2. **Si todos los lotes (42/42) ya están `escaneado`:** no modificar ningún archivo, no ejecutar el escáner y avisar claramente al usuario que todo el mapa ha sido analizado.
3. **Si queda al menos un lote pendiente:** ejecutar:
   ```bash
   npx --yes tsx tools/tester-conduccion/run.ts --siguiente --experimental
   ```
   Esto simula vehículos y peatones a alta velocidad sobre el siguiente lote pendiente (vías, puentes, cruces, túneles, deprimidos, aceras y senderos), guarda el reporte técnico completo en `docs/aburra/tester-conduccion/hallazgos/<lote>.json` (incluyendo `por_tile`, coordenadas locales y globales, `osmId`, nombre/clase de vía, agente `vehiculo`/`peaton`, severidad y detalle técnico), y actualiza automáticamente `lotes.json`, `cobertura.json` (leído por el mapa de cobertura en Modo Laboratorio → Zona → Testeo) y este `ESTADO.md`.
4. **NO corregir nada en el juego ni en la geometría.** Esta fase es estrictamente de recolección de información.
5. Responder al usuario con un resumen breve: lote escaneado, total de hallazgos (críticos/altos/medios y principales categorías), progreso acumulado (`X/42 lotes · Y/2168 tiles`), cuál lote sigue y recordarle que diga `"testea conducción"` para continuar.

## Progreso por lote

| ID | Prioridad | Región | Nombre | Tiles | Estado | Hallazgos (crit/alta/med) |
|---|---|---|---|---:|---|---|
| L01 | alta | medellin-centro | Medellín: Centro y occidente (1/2) | 52 | escaneado (gen 96) | 1467/502/592 (2561) |
| L02 | alta | medellin-centro | Medellín: Centro y occidente (2/2) | 52 | escaneado (gen 96) | 1530/489/531 (2550) |
| L03 | alta | medellin-belen-guayabal | Medellín: Belén y Guayabal (1/2) | 36 | escaneado (gen 96) | 892/292/376 (1560) |
| L04 | alta | medellin-belen-guayabal | Medellín: Belén y Guayabal (2/2) | 36 | escaneado (gen 96 + peatón) | 2739/1422/1950 (6111) |
| L05 | alta | medellin-poblado | Medellín: El Poblado | 58 | escaneado (gen 96 + peatón) | 5990/3027/4184 (13201) |
| L06 | alta | medellin-oriente | Medellín: Villa Hermosa y Buenos Aires | 58 | pendiente | - |
| L07 | alta | itagui | Itagüí (1/2) | 38 | pendiente | - |
| L08 | alta | itagui | Itagüí (2/2) | 37 | pendiente | - |
| L09 | alta | sabaneta | Sabaneta (1/2) | 35 | pendiente | - |
| L10 | alta | sabaneta | Sabaneta (2/2) | 34 | pendiente | - |
| L11 | alta | medellin-noroccidente | Medellín: Noroccidente (1/2) | 41 | pendiente | - |
| L12 | alta | medellin-noroccidente | Medellín: Noroccidente (2/2) | 40 | pendiente | - |
| L13 | alta | medellin-nororiente | Medellín: Nororiente | 61 | pendiente | - |
| L14 | media | la-estrella | La Estrella (1/3) | 47 | pendiente | - |
| L15 | media | la-estrella | La Estrella (2/3) | 47 | pendiente | - |
| L16 | media | la-estrella | La Estrella (3/3) | 46 | pendiente | - |
| L17 | media | caldas | Caldas (1/5) | 53 | pendiente | - |
| L18 | media | caldas | Caldas (2/5) | 52 | pendiente | - |
| L19 | media | caldas | Caldas (3/5) | 52 | pendiente | - |
| L20 | media | caldas | Caldas (4/5) | 52 | pendiente | - |
| L21 | media | caldas | Caldas (5/5) | 52 | pendiente | - |
| L22 | media | envigado | Envigado (1/5) | 57 | pendiente | - |
| L23 | media | envigado | Envigado (2/5) | 57 | pendiente | - |
| L24 | media | envigado | Envigado (3/5) | 57 | pendiente | - |
| L25 | media | envigado | Envigado (4/5) | 57 | pendiente | - |
| L26 | media | envigado | Envigado (5/5) | 57 | pendiente | - |
| L27 | media | bello | Bello (1/8) | 56 | pendiente | - |
| L28 | media | bello | Bello (2/8) | 56 | pendiente | - |
| L29 | media | bello | Bello (3/8) | 56 | pendiente | - |
| L30 | media | bello | Bello (4/8) | 55 | pendiente | - |
| L31 | media | bello | Bello (5/8) | 55 | pendiente | - |
| L32 | media | bello | Bello (6/8) | 55 | pendiente | - |
| L33 | media | bello | Bello (7/8) | 55 | pendiente | - |
| L34 | media | bello | Bello (8/8) | 55 | pendiente | - |
| L35 | baja | medellin-corregimientos | Medellín: Corregimientos (1/8) | 58 | pendiente | - |
| L36 | baja | medellin-corregimientos | Medellín: Corregimientos (2/8) | 58 | pendiente | - |
| L37 | baja | medellin-corregimientos | Medellín: Corregimientos (3/8) | 58 | pendiente | - |
| L38 | baja | medellin-corregimientos | Medellín: Corregimientos (4/8) | 58 | pendiente | - |
| L39 | baja | medellin-corregimientos | Medellín: Corregimientos (5/8) | 58 | pendiente | - |
| L40 | baja | medellin-corregimientos | Medellín: Corregimientos (6/8) | 57 | pendiente | - |
| L41 | baja | medellin-corregimientos | Medellín: Corregimientos (7/8) | 57 | pendiente | - |
| L42 | baja | medellin-corregimientos | Medellín: Corregimientos (8/8) | 57 | pendiente | - |

## Top problemas por categoría

| Categoría | Total | Críticas (en top guardado) | Peor ejemplo (tile, x, z, osmId, medida) |
|---|---:|---:|---|
| desfase_visual_colision | 503 | 0 | - |
| salto_multinivel | 470 | 0 | - |
| bache_escalon | 705 | 0 | - |
| via_desconectada | 402 | 0 | - |
| pendiente_irreal | 8265 | 44 | 17_34 (173.65,221.31) osm=576947001 356.36% |
| tunel_roto | 12 | 0 | - |
| deprimido_roto | 0 | 0 | - |
| acera_invasiva | 988 | 0 | - |
| curva_glitcheada | 1 | 0 | - |
| suavidad_conduccion | 5373 | 376 | 9_29 (-144.42,-50.94) osm=286198287 13147.87m/s2 |
| acera_colision_desfase | 1156 | 0 | - |
| peaton_traspaso | 5500 | 0 | - |
| peaton_obstaculo | 2608 | 0 | - |

### Fix gen 95 → 96 (slivers de inglete en `TileRoadSurfaceIndex`)
- **Causa raíz:** triángulos comprimidos en esquinas interiores de vías (`r0..r1 ≈ 0.09 m`, `ny < 0.5`) eran descartados por `MIN_DRIVABLE_NORMAL_Y`, perforando la calzada hacia terreno (ej. `15_24` osm `513379713` `397.41%` → eliminado=true).
- **Antes → después (L01–L03, 140 tiles):** `crit` **3921 → 3889 (-32)** · `via_desconectada` **222 → 196 (-26)** · `salto_multinivel` **117 → 106 (-11)** · `desfase_visual_colision` **215 → 210 (-5)** · `bache_escalon` **233 → 228 (-5)** · `pendiente_irreal` **2892 → 2915 (+23, ahora evalúa la pendiente real de asfalto sin caer a terreno)**.

## Notas de infraestructura

- **Prompt 1 (hecho):**
  - **Fixes `refY` aplicados:**
    - `src/game/physics.ts`: `getSurfaceAtXZ(curX, curZ, v.bodyY)` (l.1358) y `getWaterStateAtXZInPlace(..., v.bodyY)` (l.1316).
    - `src/game/motoPhysics.ts`: `getSurfaceAtXZ(curX, curZ, v.bodyY)` (l.219) y `getWaterStateAtXZInPlace(..., v.bodyY)` (l.180).
    - `src/game/vehicleImpactPhysics.ts`: `getWaterStateAtXZInPlace(..., v.bodyY)` (l.2507).
    - `src/game/geo.ts`: `refY?: number` opcional añadido en `getTerrainSlopeXZ` (l.242), `getWaterStateAtXZInPlace` (l.1447 → reenvía `refY` a `sampleSurfaceInPlace` en l.1470) y `getWaterStateAtXZ` (l.1484).
    - `src/engine/GameEngine.ts`: `getSurfaceAtXZ(..., playerVeh.bodyY)` en rumble (l.5231) y cámara (l.6216).
  - **Test unitario añadido:** `multi-level refY cleanly separates bridge, ground road, and underground tunnel floor` en `src/world/streaming/roadSurfaceIndex.test.ts` (verifica puente, calle a nivel y túnel con `SURFACE_META_TUNNEL_BIT`, con y sin `refY`, más pendiente por nivel y `getWaterStateAtXZ`).
  - **Resultados de verificación:** `motoPhysics.test.ts` + `vehicleWeightTransfer.test.ts` 19/19 OK · `experimentalRoads.test.ts` (hash clásico `9_63`) OK · `roadSurfaceIndex.test.ts` 4/5 OK (incluye el test nuevo; 1 fallo preexistente en `Steep 70° cliff and locked tile border road`) · `vehiclePhysics.test.ts` 3 fallos preexistentes no relacionados (handbrake flick, ragdoll bounce, police top speed 36≠37) · `tsc --noEmit` OK.
  - **Pendientes detectados para Prompt 2/4 (no tocados para no alterar geometría):**
    1. `buildTileRoadSurfaceIndex` (`src/world/streaming/roadSurfaceIndex.ts:790–821`) registra aceras analíticas fijas (`2.0 m`, `+0.14 m`) incluso en modo `experimental`, donde la malla visual viene de `andenesPlanta` (recortes Clipper, aceras de puente y parapetos).
    2. `extraTunnelQuads` (`roadSurfaceIndex.ts:835`) guarda `roadClass = 1` fijo en lugar del `roadClass` real de la vía.
    3. Consultas secundarias aún sin `refY`: `src/game/physics.ts:640,1049`, `src/game/vehicleFireExplosion.ts:259,466`, `src/game/puddles.ts:221,245,258` y `src/engine/GameEngine.ts:5639`.
- **Prompt 2 (hecho):** creados `tools/tester-conduccion/detectores.ts` (índice espacial de triángulos + 10 detectores + dedupe 6 m), `tools/tester-conduccion/detectores.test.ts` (6/6 OK) y `tools/tester-conduccion/run.ts` (`--lote`, `--tiles`, `--experimental`, `--max-hallazgos`, `--out`). Validado con `18_25,19_31` (`exp=1 gen=95`): **5.6 s**, **252 vías**, **28.012 muestras**, **80 hallazgos** (`crit=53 alta=17 med=10`: `desfase_visual_colision=2`, `bache_escalon=2`, `via_desconectada=5`, `pendiente_irreal=27`, `acera_invasiva=6`, `suavidad_conduccion=38`) en `docs/aburra/tester-conduccion/hallazgos/_smoke_18_25_19_31.json`. `tsc --noEmit` OK.

