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
| `src/world/streaming/aburraGeometry.ts` | Generador principal de geometría procedural: calzadas, perfiles conformados, aceras rectas (`emitSideSegment`), esquinas curvas (`emitCornerSidewalkFan`, `emitTaperedCornerSidewalk`), recorte (`buildSidewalkClipIndex`, `emitClippedSidewalkTopTri`) y muestreo de borde vecino (`sampleClampedSidewalkWidth`, `sampleMiteredEdgeHitOnSeg`). |
| `src/world/streaming/experimentalRoads.ts` | Preprocesado y reglas aisladas del algoritmo experimental (`experimental: true`). |
| `src/world/streaming/roadJunctions.ts` | Construcción del grafo y polígonos de intersecciones (`evalJunctionSurfaceY`, esquinas, patas). |
| `src/world/streaming/geometryCache.ts` | Caché IndexedDB LRU (`GEOMETRY_GENERATOR_VERSION` actual: **`24`**). Separada con sufijo `:exp` para experimental. |
| `src/world/streaming/experimentalRoads.test.ts` | Suite de regresión (6/6 tests): identidad byte a byte del clásico en `9_63`, bordes sin cruces falsos, puentes, laderas, costuras en `9_65` y transiciones suaves de aceras mixtas en `9_65`. |
| `tools/red-vial/audit.ts` | Auditoría global de invariantes `I1..I16` sobre muestra representativa de 51 tiles (`--muestra --experimental --resumen`). |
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

### Último baseline verificado
- **`GEOMETRY_GENERATOR_VERSION`:** `24`
- **Tests:** `npx tsx --test src/world/streaming/experimentalRoads.test.ts` → **6/6 PASS**
- **Auditoría 51 tiles** (`npx tsx tools/red-vial/audit.ts --muestra --experimental --resumen`, `98.3 s`):
  - `I1 = 40` (antes `40` en gen=23/22/21/20, `43` en gen=19, `52` en gen=18, `75` en gen=17)
  - `I2 = 42331` (igual)
  - `I3 = 588.05 m²` (igual; antes `592.28 m²` en gen=21)
  - `I4 = 279.4 m²` (igual; antes `311.21 m²` en gen=21)
  - `I5 = 13316` (igual; antes `13954` en gen=22, **`-638` / `-4.6%`**)
  - `I6 = 89.65 %`
  - `I7 = 36` | `I8 = 29` | `I9 = 1558` (antes `1559` en gen=21) | `I10 = 18` | `I11 = 3`
  - `I12 = 146.2 m²` (antes `147.69 m²` en gen=21) | `I13 = 16416` | `I14 = 1607` (antes `1572`, `+35` astillas de faldón `< 0.01 m²` en segmentos muy cortos junto a cruce) | `I15 = 99.61 % (PASS)` | `I16 = 0 %`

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
const neighbors = { north: north?.grid ?? null, south: south?.grid ?? null, west: west?.grid ?? null, east: east?.grid ?? null };
const neighborTiles = [
  [0, -1, north], [0, 1, south], [-1, 0, west], [1, 0, east],
  [-1, -1, nw], [1, -1, ne], [-1, 1, sw], [1, 1, se],
].filter((x) => x[2]).map(([, dx, dz, e]: any) => ({ tile: e.tile, grid: e.grid, offsetX: dx * manifest.tileSize, offsetZ: dz * manifest.tileSize }));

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
6. **Correr pruebas de regresión:**
   ```bash
   npx tsx --test src/world/streaming/experimentalRoads.test.ts
   ```
   Confirmar **6/6 PASS** (especialmente el test #1 de identidad byte a byte del clásico en `9_63`).
7. **Correr auditoría de 51 tiles:**
   ```bash
   npx tsx tools/red-vial/audit.ts --muestra --experimental --resumen
   ```
   Comparar `I1..I16` contra el baseline de la sección 4 (y evitar regresiones grandes; si algo empeora, investigar la causa antes de cerrar).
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
