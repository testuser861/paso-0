# Workflow de Remodelación de Edificios Importantes e Iglesias

Guía paso a paso para remodelar monumentos, torres icónicas, iglesias y edificios emblemáticos del Valle de Aburrá manteniendo el **estilo visual blocky cohesivo**, buen rendimiento (0 draw calls ni texturas extra), alineación exacta con vías/terreno y seguimiento en el menú **Zona**.

---

## 1. Edificios ya remodelados

| Edificio / Iglesia | Tile | OSM ID | Módulo | Piezas compartidas (`kit/`) |
| --- | --- | --- | --- | --- |
| Basílica Metropolitana de Medellín | `25_27` | `366050226` | `src/world/streaming/geometry/landmarks/basilicaMetropolitana.ts` | `core`, `openings`, `roofs`, `facade`, `props` |
| Edificio Coltejer | `25_28` | `31973359` | `src/world/streaming/geometry/landmarks/edificioColtejer.ts` | `core`, `facade`, `props` |
| Catedral Nuestra Señora de las Mercedes (Caldas) | `9_63` (+ Caldas clásico) | `431969846` | `src/world/streaming/geometry/landmarks/catedralLasMercedes.ts` | `core`, `openings`, `roofs`, `facade`, `props`, `surroundings`, `colliders` |

> La fuente de verdad que marca un lugar como **Hecho** en el menú **Zona** y enumera las categorías de piezas que usa cada edificio es:
> `src/world/streaming/geometry/landmarks/registry.ts` (`REMODELED_LANDMARK_CATALOG` → deriva `REMODELED_LANDMARK_OSM_IDS`).

---

## 1.5. Sistema modular de piezas compartidas (`kit/`)

Todos los edificios remodelados comparten un kit de piezas reutilizables bajo `src/world/streaming/geometry/landmarks/kit/` (importado desde `./kit`):

| Módulo | Responsabilidad |
| --- | --- |
| `kit/core.ts` | Sistema local `LandmarkLocalFrame`, transformaciones (`toWorld`, `toWorldDir`), emisión con winding seguro (`pushArchTri`, `pushArchQuad`, `pushOrientedFastTri`, `pushOrientedFastQuad`), cajas, paneles, arcos frontales, discos y tambores octogonales. |
| `kit/openings.ts` | Puertas y portales de madera (`emitWoodPortalDoor`), ventanas enmarcadas (`emitFramedWindow`), persianas (`emitLouverPanel`) y ventanales continuos (`emitRibbonWindowBand`). |
| `kit/roofs.ts` | Cubiertas a dos aguas orientadas en `U`/`W` (`emitPitchedRoofU`, `emitPitchedRoofW`) y faldones laterales (`emitLeanToRoofU`). |
| `kit/facade.ts` | Balaustradas (`emitBalustradeRun`), dentículos (`emitDentilCourse`) y fajas comerciales (`emitStorefrontBand`). |
| `kit/props.ts` | Cruces (`emitCrossFinial`), urnas/remates (`emitUrnFinial`), relojes (`emitClockDial`), bancas de piedra (`emitStoneBench`), pendones (`emitHangingBanner`) y mástiles (`emitFlagpoleMast`). |
| `kit/materials.ts` | Presets reales del shader `aMatParams` (`WALL_MATERIAL_PRESETS`) y detalles adosados a pared (`emitWallDownspout`, `emitWallMeterBox`, `emitWallShutterBox`, `emitWallSoclePlinth`). |
| `kit/trafficSigns.ts` | Señales colombianas `SR-*`, `SP-*`, `SI-*` y placas de nomenclatura (`emitTrafficSign`). |
| `kit/sidewalkDetails.ts` | Bolardos, materas, canecas, sumideros, tapas de alcantarilla, franja podotáctil y rebajes peatonales. |
| `kit/roadDetails.ts` | Resaltos parabólicos, pasos cebra, cajas amarillas y estoperoles. |
| `kit/buildingRules.ts` | Reglas de ubicación de elementos de edificios/casas según tipología, OSM y Google 2.5D. |
| `kit/catalog.ts` | Catálogo unificado de ubicación típica (`ASSET_PLACEMENT_CATALOG`) para futuros algoritmos. |
| `kit/integrity.ts` | Validador de estanqueidad (`auditBufferIntegrity`): detecta NaN, normales inválidas, triángulos degenerados y aristas abiertas (tapas/bases faltantes o costuras desconectadas). |
| `kit/index.ts` | Exportación unificada del kit. |

> **Guía ampliada de almacenamiento, reglas de ubicación y vegetación desde imagen:**
> Ver `docs/aburra/SISTEMA_ASSETS_Y_CATALOGO.md` y `src/game3d/trees/vegetationCatalog.ts`.
>
> **Regla de mejora acumulativa (entre cuentas y prompts):**
> Cuando un prompt pida mejorar un elemento reutilizable (puertas, ventanas, techos, balaustradas, cruces, relojes, bancas, señales, detalles de acera, resaltos o especies vegetales), **actualiza primero la función correspondiente en `kit/`** (o `vegetationCatalog.ts` para árboles/plantas desde imagen) en lugar de duplicarla dentro de un solo monumento. Así la mejora queda almacenada de forma reutilizable sin aplicar cambios no solicitados al resto del mapa.

---

## 2. Principios de estilo visual cohesivo (Blocky 3D)

1. **Geometría blocky y limpia**: formas prismáticas, escalonadas y facetas bien definidas que dialoguen con el resto de la ciudad. Curvas (agujas, cúpulas, arcos, remates cóncavos) se aproximan con **4–7 segmentos** limpios — nunca mallas suaves de miles de polígonos.
2. **Solo buffers compartidos (0 draw calls nuevos)**:
   - `wallsBuf: ArchLayerBuffer` → muros principales (`styleNorm = 0.25` activa relieve de ladrillo en el shader; `styleNorm = 0` deja concreto/estuco liso).
   - `trimBuf: ArchLayerBuffer` → zócalos de granito, cornisas, arcos, columnas, nervaduras, ventanas oscuras empotradas, cúpulas de cobre, cruces, mástiles y banderas (`styleNorm = 0`).
   - `roofBuf: FastLayerBuffer` → techos de teja de barro o terrazas planas.
   - `buf: FastLayerBuffer` (en LOD *mid*) → silueta reconocible y ligera para verse a media y larga distancia.
3. **Paleta multiplicada por texturas base**: los colores de vértice se multiplican por `facadeMap` (`#d9d3c9`), `trimMap` (`#e4ded4`) y `roofMap` (patrón de teja terracota). Usa colores ligeramente saturados/contrastados y sombreado sutil por cara (`shadeFront` / `shadeSide` entre `0.72` y `1.0`) para dar volumen legible.
4. **Proporciones fieles a fotos reales**: pide o revisa varias fotos de referencia (fachada principal, laterales, parte trasera y vista aérea). Corrige alturas `heightDm` si el dato satelital 2.5D está subestimado (contrastando con `osmHeightDm` y los edificios vecinos del mismo tile).
5. **Presupuesto de vértices**: mantén el detalle enfocado en la silueta y los elementos icónicos (torres, cúpulas, nervaduras, remates, escalinatas, banderas). Evita microdetalles invisibles a distancia de juego.

---

## 3. Detalles técnicos clave de los buffers

En `ArchLayerBuffer`, los campos exactos son:
- `buf.pos` (3 floats por vértice: `x, y, z`)
- `buf.norm` (3 floats por vértice: normal unitaria saliente)
- `buf.col` (3 floats por vértice: `r, g, b`)
- `buf.uv` (2 floats por vértice: `u, v`)
- `buf.matParams` (**2 floats por vértice**: `styleNorm, seed` — nunca 3)

En `FastLayerBuffer`, usa `pushFastTri(...)` de `src/world/streaming/geometry/common.ts`.

---

## 4. Paso a paso para remodelar un nuevo edificio o iglesia

### Paso 1: Inspeccionar el tile y el registro OSM real
Los tiles están empaquetados en `public/maps/aburra/packs/p_{sx}_{sz}.bin` (`sx = Math.floor(ix / 4)`, `sz = Math.floor(iz / 4)`), con entradas:
- `tiles/t_{ix}_{iz}.json.gz` (edificios, vías, agua, plazas, POIs)
- `tiles/h_{ix}_{iz}.bin.gz` (grilla de alturas `126×126`, espaciado `4 m`)

Antes de modelar, verifica:
- El `osmId` exacto del edificio (y su entrada en `public/maps/aburra/places_catalog.json.gz`, recordando que el catálogo puede incluir además un POI sintético con ID `10_000_000_000_000 + osmId`).
- Los vértices reales `polyDm` (en decímetros relativos al centro del tile) y su orientación respecto a calles, plazas y cerros.
- `baseYdm`, `heightDm`, `osmHeightDm` y las alturas de los edificios vecinos del tile.
- Las vías vehiculares (`roadClass <= 3`) y peatonales (`roadClass >= 4`) cercanas con su ancho real `widthM`.

> **Importante (El Centro):** si el tile está en el centro de Medellín (`23_27..26_29`, Parque Berrío, Coltejer, Basílica, San Antonio), aplica `applyCentroTerrainSmoothingToGrid` de `src/world/streaming/centroTerrain.ts` en tus scripts de inspección para medir con el terreno ya suavizado.

### Paso 2: Crear el módulo del monumento
Crea `src/world/streaming/geometry/landmarks/<nombreEdificio>.ts` siguiendo la misma estructura que `basilicaMetropolitana.ts` y `edificioColtejer.ts`:

- Exporta `const <NOMBRE>_OSM_ID = <id>;`
- `resolve<Nombre>Frame(b, gradedGrid, tileSizeM)`:
  - Deriva un sistema local ortogonal `(u, w)` desde la arista principal del polígono OSM.
  - Calcula `floorY` muestreando `sampleLocalTileHeightY(gradedGrid, tileSizeM, ...)` en los accesos/portales para que las puertas queden a ras del suelo.
  - Calcula `buryY` por debajo tanto de `dmToGameY(b.baseYdm)` como de la esquina más baja del perímetro (`- BUILDING_BURY_DEPTH_M - 1.5`) para que nunca flote en pendientes.
  - Verifica que la huella (incluidas cornisas, escalinatas y salientes) **no invada ninguna vía vehicular**. Si hay un ligero solape por imprecisión del polígono OSM, documenta un desplazamiento lateral mínimo verificándolo numéricamente contra `renderRoads`.
- `emit<Nombre>Near(b, wallsBuf, trimBuf, roofBuf, gradedGrid, tileSizeM): boolean`
  - Construye la versión detallada reutilizando solo los 3 buffers compartidos.
  - Garantiza normales salientes y longitudes unitarias.
- `emit<Nombre>Mid(b, buf, gradedGrid, tileSizeM): boolean`
  - Construye una silueta ligera con los rasgos icónicos (torres, cúpulas, remate, banderas) para que el edificio siga siendo reconocible desde lejos.

### Paso 3: Conectarlo en `propsAndBuildings.ts`
En `src/world/streaming/geometry/propsAndBuildings.ts`:
1. Importa `<NOMBRE>_OSM_ID`, `emit<Nombre>Near` y `emit<Nombre>Mid`.
2. En `buildBuildingsNearData`, **difiere** la emisión de los monumentos (igual que `deferredBasilicas` y `deferredColtejers`) hasta **después** del bucle normal de edificios. Así su `trim` nunca agota `MAX_TILE_TRIM_FLOATS` ni deja sin molduras a los edificios vecinos del mismo tile.
3. En `buildBuildingsMidSimpleData`, despacha `<NOMBRE>_OSM_ID` hacia `emit<Nombre>Mid(b, buf, gradedGrid, tileSizeM)`.

### Paso 4: Registrar en `REMODELED_LANDMARK_CATALOG` (menú **Zona**)
Abre `src/world/streaming/geometry/landmarks/registry.ts` y agrega la entrada en `REMODELED_LANDMARK_CATALOG` indicando su `osmId`, `name`, `tile`, `module` y las categorías `parts` que utiliza (`core`, `openings`, `roofs`, `facade`, `props`, `surroundings`, `colliders`). `REMODELED_LANDMARK_OSM_IDS` se deriva automáticamente del catálogo:

```ts
export const REMODELED_LANDMARK_CATALOG: readonly RemodeledLandmarkEntry[] = [
  // ...
  {
    osmId: <NOMBRE>_OSM_ID,
    name: '<Nombre visible>',
    tile: '<ix>_<iz>',
    module: 'src/world/streaming/geometry/landmarks/<nombreEdificio>.ts',
    parts: ['core', 'openings', 'roofs', 'facade', 'props'],
  },
];
```

Con esto, `src/components/LabLandmarksDropdown.tsx` automáticamente:
- Pinta la fila, el punto y el texto en **verde esmeralda**.
- Muestra el sello **Hecho** con icono de verificación.
- Actualiza el contador verde de edificios remodelados en el encabezado del desplegable.
- Reconoce tanto el `osmId` del edificio como su POI sintético (`10_000_000_000_000 + osmId`).

### Paso 5: Invalidar la caché de geometría
Incrementa `GEOMETRY_GENERATOR_VERSION` (+1) en `src/world/streaming/geometryCache.ts` para que los navegadores descarten bundles viejos guardados en IndexedDB y muestren el edificio nuevo al recargar.

---

## 5. Checklist de verificación antes de cerrar

1. **Holgura vial**: mide la distancia desde cada cuerpo/cornisa/escalinata del modelo hasta cada vía cercana usando `widthM * 0.5`. Ninguna vía vehicular debe quedar invadida.
2. **Apoyo en terreno**: confirma que `floorY` deja los accesos visibles y `buryY` cubre todas las esquinas sin flotar.
3. **Geometría válida y estanca (sin gaps ni tapas abiertas)**: las primitivas de `kit/` (`emitBox`, `emitFastBox`, `emitPolygonDrum`, `emitOctagonalDrum`, `emitFastOctagonalDrum`, `emitPitchedRoof*`, `emitLeanToRoofU`) cierran sus caras inferiores/superiores por defecto y comparten anillos de vértices exactos. Solo desactiva `capBottom`/`bottom` cuando una pieza esté enterrada o tenga un plafón interior propio. Ejecuta `auditBufferIntegrity` (o `buildTileNearGeometryBundle` / `buildTileMidGeometryBundle`) y verifica:
   - `nan === 0`
   - `badNormals === 0`
   - `degenerateTriCount === 0`
   - En primitivas sólidas, `openBoundaryEdges === 0`.
4. **Registro en catálogo**: comprueba con `isRemodeledLandmarkOsmId(<osmId>)` que el monumento coincide en `places_catalog.json.gz`.
5. **Compilación y tipos**: ejecuta build y `tsc --noEmit` sin errores.
6. **Servidor actualizado**: reinicia el servidor de desarrollo para servir el nuevo bundle en `dist/` y recarga el tile en el navegador para la revisión visual final (comparando con las fotos de referencia).
