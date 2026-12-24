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
| `src/world/streaming/geometryCache.ts` | Caché IndexedDB LRU (`GEOMETRY_GENERATOR_VERSION` actual: **`13`**). Separada con sufijo `:exp` para experimental. |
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
   - En esquinas mixtas (una calle con acera y otra sin acera) muy agudas (`arcLen < 1.5 m`), omite astillas elevadas y cierra el bolsillo cóncavo a ras del asfalto (`evalEdgeY + 0.003` + sello de `0.18 m`).
   - En esquinas mixtas normales, `emitTaperedCornerSidewalk` ahúsa ancho y altura progresivamente con `computeSmoothSidewalkCurbHeight` hasta quedar a ras.
   - **Pendiente transversal nivelada en esquinas:** en modo experimental, `emitTaperedCornerSidewalk`, `emitCornerSidewalkFan` (vía `flatOuterY = true`) y la tira curva no ahusada mantienen el borde exterior a la cota del bordillo interior (igual que `emitSideSegment`), eliminando escalones verticales (ej. 24 cm) al unir tramos rectos y esquinas curvas en calles inclinadas.
   - **Empalme exacto contra vía vecina sin aceras:** `sampleMiteredEdgeHitOnSeg` intersecta el rayo lateral de la acera directamente contra la arista ingleteada renderizada de la vía vecina sin acera, igualando **XZ y altura Y** (error `< 0.3 mm`), junto con `pad = 0.0` / `segCapExt = 0.0` en `buildSidewalkClipIndex` (`tightSeam = true`) para eliminar rendijas verdes hacia el terreno.

### Último baseline verificado
- **`GEOMETRY_GENERATOR_VERSION`:** `13`
- **Tests:** `npx tsx --test src/world/streaming/experimentalRoads.test.ts` → **6/6 PASS**
- **Auditoría 51 tiles** (`npx tsx tools/red-vial/audit.ts --muestra --experimental --resumen`, `88.0 s`):
  - `I1 = 63` (antes `65`)
  - `I2 = 41373` (antes `42155` / `44352`)
  - `I3 = 577.78 m²` (antes `721.69 m²`)
  - `I4 = 333.12 m²` (antes `457.89 m²`)
  - `I5 = 15680` (antes `21969`, **-28.6 %**)
  - `I6 = 90.46 %`
  - `I7 = 36` | `I8 = 30` | `I9 = 1515` | `I10 = 20` | `I11 = 3`
  - `I12 = 147.69 m²` | `I13 = 16418` | `I14 = 2121` | `I15 = 99.68 % (PASS)` | `I16 = 0 %`

*(Nota conocida: `I14` subió de `1821` a `2121` por triángulos muy finos `< 0.01 m²` en recortes exactos `pad = 0.0` / subdivisiones de `outerY`; si vuelves a tocar `emitSideSegment` o `buildSidewalkClipIndex`, vigila que `I14` no siga creciendo).*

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
