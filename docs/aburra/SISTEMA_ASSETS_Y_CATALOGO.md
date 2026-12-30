# Sistema Modular de Assets, Almacenamiento y Reglas de Ubicación

Documentación central de **división, almacenamiento y ubicación típica** de los assets reutilizables del Valle de Aburrá (arquitectura, texturas de pared, señales de tránsito, detalles de acera, reductores/demarcación vial y vegetación).

> **Estado actual (solo biblioteca y documentación):**
> Ninguno de los nuevos módulos (`materials`, `trafficSigns`, `sidewalkDetails`, `roadDetails`, `vegetationCatalog`) se aplica automáticamente al mapa todavía. Su propósito actual es estandarizar **dónde se guarda cada asset** y **dónde suele ubicarse** para que tanto las remodelaciones puntuales entre cuentas como un **futuro algoritmo de rellenado/bakeo** puedan consumirlos de forma limpia y consistente.

---

## 1. Mapa de almacenamiento (dónde vive cada familia)

| Familia | Ruta en el repositorio | Propósito | Buffer / Sistema destino |
| --- | --- | --- | --- |
| Núcleo geométrico | `src/world/streaming/geometry/landmarks/kit/core.ts` | Transformaciones locales `(u, w)`, cajas, paneles, discos, tambores y primitivas winding-safe. | `wallsBuf` / `trimBuf` / `roofBuf` |
| Vanos y carpintería | `src/world/streaming/geometry/landmarks/kit/openings.ts` | Puertas, portales en arco, ventanas enmarcadas, persianas y ventanales continuos. | `trimBuf` |
| Cubiertas | `src/world/streaming/geometry/landmarks/kit/roofs.ts` | Techos a dos aguas en teja (`U`/`W`) y faldones laterales. | `roofBuf` |
| Fachada e identidad | `src/world/streaming/geometry/landmarks/kit/facade.ts` | Balaustradas con balaustre torneado, dentículos, balcones en hierro forjado, aleros y fajas comerciales. | `trimBuf` |
| Props arquitectónicos | `src/world/streaming/geometry/landmarks/kit/props.ts` | Cruces, urnas, relojes, bancas de piedra, pendones colgantes y mástiles. | `trimBuf` |
| **Texturas y detalles de pared** | `src/world/streaming/geometry/landmarks/kit/materials.ts` | Presets reales del shader `aMatParams` (`WALL_MATERIAL_PRESETS`) + bajantes, contadores, cajones de cortina y zócalos. | `wallsBuf` / `trimBuf` |
| **Señales de tránsito** | `src/world/streaming/geometry/landmarks/kit/trafficSigns.ts` | Señales colombianas `SR-*`, `SP-*`, `SI-*` y placas de nomenclatura vial (`emitTrafficSign`). | `trimBuf` |
| **Detalles de acera y plaza** | `src/world/streaming/geometry/landmarks/kit/sidewalkDetails.ts` | Bolardos, materas, canecas, sumideros, alcantarillas, franja podotáctil y rebajes peatonales. | `trimBuf` |
| **Reductores y demarcación vial** | `src/world/streaming/geometry/landmarks/kit/roadDetails.ts` | Resaltos parabólicos, pasos cebra, cajas amarillas de cruce despejado y estoperoles. | `trimBuf` |
| **Reglas de edificios y casas** | `src/world/streaming/geometry/landmarks/kit/buildingRules.ts` | Tipologías (`BUILDING_ARCHETYPE_RULES`), matriz por elemento y clasificador puro según OSM + Google 2.5D. | Contrato para futuros algoritmos |
| **Catálogo maestro** | `src/world/streaming/geometry/landmarks/kit/catalog.ts` | Registro legible por máquina (`ASSET_PLACEMENT_CATALOG`) con módulo, símbolo, zona y espaciado típico. | Contrato para futuros algoritmos |
| **Vegetación activa (runtime)** | `src/game3d/trees/treeSpecies.ts` | Las 8 especies base activas × 3 variantes = **24 modelos** cacheados e instanciados en `TreeSystem`. | `TreeSystem` |
| **Vegetación desde imagen (almacén)** | `src/game3d/trees/vegetationCatalog.ts` | `CUSTOM_VEGETATION_LIBRARY` + `BASE_VEGETATION_PLACEMENT_PROFILES` + validador y conversor a `TreeSpeciesParams`. | Futuro bakeo / `treeGenerator.ts` |
| **Catálogo de monumentos** | `src/world/streaming/geometry/landmarks/registry.ts` | `REMODELED_LANDMARK_CATALOG` (marca en verde en el menú Zona). | UI / Tiles |

---

## 2. Dónde suelen ir los assets (reglas urbanas para futuros algoritmos)

### 2.1. Texturas de pared (`kit/materials.ts` ↔ `src/game3d/worldShaderEnhancer.ts`)

El shader principal lee `aMatParams.x` (`styleNorm`), que se multiplica por `4.0` para seleccionar el estilo:

| Clave | `styleNorm` | `styleId` | Uso típico |
| --- | --- | --- | --- |
| `stucco` | `0.00` | `0` | Iglesias neoclásicas, casas coloniales revocadas y muros interiores de patios. |
| `brick` | `0.25` | `1` | Edificios en ladrillo a la vista paisa, panaderías/galerías y Basílica Metropolitana. |
| `modern_panel` | `0.50` | `2` | Oficinas, centros comerciales contemporáneos y basamentos en concreto a la vista. |
| `corrugated_metal` | `0.75` | `3` | Bodegas, talleres, cerramientos y cortinas industriales. |
| `ashlar_stone` | `1.00` | `4` | Zócalos patrimoniales, muros de contención de rampas/escalinatas y pilares en bloque gris. |

**Detalles adosados a fachada (`sidewalk_inner` / `building_facade`):**
- `emitWallDownspout`: en las juntas laterales entre dos predios o esquinas bajo aleros, desde cubierta hasta la acera.
- `emitWallMeterBox`: a `1.1–1.6 m` de altura junto a accesos residenciales o locales.
- `emitWallShutterBox`: sobre vanos comerciales de primer piso (`2.5–3.0 m`).
- `emitWallSoclePlinth`: base inferior de `0.9–1.8 m` en fachadas patrimoniales y comerciales contra humedad.

---

### 2.2. Señales de tránsito (`kit/trafficSigns.ts`)

| Código / ID | Forma y color | Altura centro placa | Dónde suele ir |
| --- | --- | --- | --- |
| `SR-01` (`sr_pare`) | Octágono rojo | `2.35 m` | Esquinas sin semáforo, `0.50–0.80 m` del sardinel, mirando al tráfico entrante. |
| `SR-28` (`sr_prohibido_parquear`) | Disco blanco/rojo | `2.30 m` | Cada `35–60 m` en tramos comerciales, iglesias, bancos y rutas de bus. |
| `SR-30` (`sr_velocidad`) | Disco blanco/rojo | `2.35 m` | Avenidas, zonas escolares y `15–25 m` antes de resaltos. |
| `SR-38` (`sr_sentido_unico`) | Rectángulo negro/blanco | `2.40 m` | Esquinas de vías de un solo sentido, perpendicular a la vía transversal. |
| `SP-46` (`sp_peatones`) | Rombo amarillo | `2.35 m` | `15–30 m` antes de cebras, parques principales, iglesias y escuelas. |
| `SP-25` (`sp_reductor`) | Rombo amarillo | `2.35 m` | `10–25 m` antes de cada resalto parabólico (`emitSpeedHump`). |
| `SI-04` (`si_paradero`) | Rectángulo azul/blanco | `2.45 m` | Rutas de buses/colectivos, a `>= 8 m` de la esquina. |
| `NOM` (`nomenclatura`) | Placa azul/blanca | `2.65 m` | Esquinas de manzana, en poste o adosada a fachada (`2.6–3.1 m`). |

---

### 2.3. Detalles en las aceras y plazas (`kit/sidewalkDetails.ts`)

| Asset | Función | Franja | Distancia al sardinel | Espaciado típico |
| --- | --- | --- | --- | --- |
| Bolardo | `emitBollard` | `sidewalk_curb` / `atrium_or_plaza` | `0.35–0.55 m` | `1.4–2.2 m` |
| Matera en concreto | `emitPlanterBox` | `sidewalk_furniture` / `atrium_or_plaza` | `0.60–1.40 m` | `6–12 m` (aceras `>= 3 m`) |
| Caneca pública | `emitTrashBin` | `sidewalk_furniture` | `0.45–0.75 m` | `30–60 m` (paraderos/parques) |
| Sumidero pluvial | `emitStormGrate` | `sidewalk_curb` (cuneta) | `0.00–0.45 m` | `35–65 m` (aguas arriba de cebras) |
| Tapa de alcantarilla | `emitManholeCover` | `roadway` / `sidewalk_furniture` | Variable (eje/cámara) | `45–90 m` |
| Franja podotáctil | `emitTactileStrip` | `sidewalk_curb` | `0.25–0.85 m` | Detrás de cada rebaje / antes de gradas |
| Rebaje peatonal | `emitCurbRamp` | `sidewalk_curb` / `intersection` | `0.00–1.20 m` | Alineado 1:1 con `emitZebraCrossing` |

---

### 2.4. Reductores de velocidad y demarcación vial (`kit/roadDetails.ts`)

| Asset | Función | `roadClass` típica | Regla de ubicación |
| --- | --- | --- | --- |
| Resalto parabólico | `emitSpeedHump` | `2..3` (no autopistas `0`) | Frente a colegios, parques, iglesias y entradas a barrios; cada `60–140 m`, siempre con `SP-25` antes. |
| Paso cebra | `emitZebraCrossing` | `1..3` | En accesos de cruces o frente a plazas/templos; alinear con `emitCurbRamp` + `emitTactileStrip`. |
| Caja amarilla | `emitYellowGridBox` | `1..2` | En el centro de intersecciones congestionadas, salidas de bomberos o esquinas de parque principal. |
| Fila de estoperoles | `emitRoadStudRow` | `1..3` | Bandas de alerta `5–12 m` antes de resaltos, glorietas o cruces escolares. |

---

### 2.5. Elementos de edificios y casas según tipo de residencia, OSM y Google 2.5D (`kit/buildingRules.ts`)

Un futuro algoritmo puede clasificar cada `TileBuilding` combinando los campos **reales** ya empaquetados en el tile (`src/world/streaming/types.ts` y `src/world/streaming/buildingHeights25d.ts`):

- **Geometría y orientación**: `polyDm` (permite hallar `minSpanM`, `maxSpanM`, la cara frontal hacia la vía más cercana y detectar medianeros `party_wall` que tocan otro edificio).
- **Altura y pisos (Google Open Buildings 2.5D vs OSM)**: `heightDm`, `floors`, `heightSource: '2.5d' | 'osm'`, y los originales `osmHeightDm` / `osmFloors` cuando hay lectura 2.5D horneada.
- **Confianza de huella**: `source: 'osm' | 'google_ob'` y `obConfidence` (0..1) para polígonos rellenados por Google Open Buildings v3.
- **Uso del suelo**: `styleCode` (`0` ladrillo, `1` colonial, `2` moderno, `3` iglesia, `4` industrial, `5` hospital), `name`, `address` y `poisInside` (`{ name, category }[]`).

#### Tipologías de residencia y edificación

| Tipología (`BuildingArchetypeId`) | `styleCode` | Pisos / Altura (2.5D) | Material shader (`aMatParams`) | Cubierta | Qué suele llevar en 1° piso vs pisos altos |
| --- | --- | --- | --- | --- | --- |
| `casa_colonial_1_2` | `1` | `1–2` (`3.2–7.6 m`) | `stucco` (`0.00`) | Teja a dos aguas + alero | Puerta de madera, ventanas con reja, zócalo bajo, contador. Arriba: balcón hierro/madera y alero con canes. |
| `casa_ladrillo_barrial` | `0` | `1–3` (`3.5–10.2 m`) | `brick` (`0.25`) | Teja a dos aguas | Acceso metálico/madera, ventana lateral, zócalo, garaje si ancho `>= 6 m`. Arriba: ventanas enmarcadas y balcón sencillo. |
| `comercio_mixto_2_4` | `0, 1, 2` | `2–4` (`6.8–14.5 m`) | `stucco` / `brick` / `modern_panel` | Terraza con parapeto | Cortina metálica, faja comercial de color, toldo y letrero (`poisInside`). Arriba: balcones o ventanales residenciales. |
| `edificio_residencial_alto` | `0, 2` | `5–30` (`15–95 m`) | `brick` / `modern_panel` | Terraza con parapeto | Portería con marquesina, zócalo, medidores y parqueadero. Arriba: ritmo repetitivo de balcones y losas. |
| `torre_corporativa_moderna` | `2` | `5–40` (`18–140 m`) | `modern_panel` (`0.50`) | Terraza técnica | Lobby de doble altura y pórtico limpio. Arriba: ventanales continuos en banda (`emitRibbonWindowBand`). |
| `iglesia_patrimonial` | `3` | `2–8` (`9–65 m`) | `ashlar_stone` (`1.00`) / `stucco` / `brick` | Cúpula, campanario y teja | Atrio elevado, escalinata, zócalo de mármol/piedra, 1 o 3 portales en arco. Arriba: dentículos, balaustrada, urnas, reloj y cruz. |
| `bodega_industrial` | `4` | `1–3` (`4.5–13 m`) | `corrugated_metal` (`0.75`) / `brick` | Cubierta metálica | Portones anchos de cortina metálica y zócalo. Arriba: celosías de ventilación altas. |
| `hospital_equipamiento` | `5` | `2–10` (`7–35 m`) | `modern_panel` / `stucco` | Terraza con parapeto | Acceso institucional con marquesina, rampa y podotáctil. Arriba: ventanales regulares en banda. |
| `quiosco_anexo_bajo` | `0, 1, 2` | `1` (`2.2–4.2 m`) | `stucco` / `corrugated_metal` | Marquesina liviana | Ventanilla simple; **sin** balcones, cornisas pesadas ni detalles de azotea. |

#### Dónde suele ir cada elemento arquitectónico

| Elemento | Módulo / función | Piso | Cara permitida | Altura / espaciado | Condición OSM / Google 2.5D y exclusiones |
| --- | --- | --- | --- | --- | --- |
| Portal / puerta de madera | `openings.ts` → `emitWoodPortalDoor` | `ground` | `street_front`, `secondary_street` | `0.0–3.8 m` | Centrado en fachada principal (1 o 3 en iglesias). Nunca en `party_wall` ni `google_ob` de baja confianza. |
| Ventana enmarcada | `openings.ts` → `emitFramedWindow` | `ground`, `second`, `upper` | `street_front`, `secondary_street`, `rear` | `1.1–2.7 m` / cada `2.4–3.8 m` | Solo si largo de cara `>= 3.6 m`; repetir pisos según `floors` (2.5D). Omitir en `party_wall` y sobre cortina comercial. |
| Ventanal en banda | `openings.ts` → `emitRibbonWindowBand` | `second`, `upper` | `street_front`, `secondary_street` | `0.95–2.65 m` | `styleCode` `2`/`5`, `minSpanM >= 6.0` y `heightDm >= 90`. Evitar en casas coloniales o quioscos. |
| Persiana / celosía | `openings.ts` → `emitLouverPanel` | `upper`, `top` | `street_front`, `secondary_street`, `rear` | `2.2–4.5 m` | Campanarios de iglesias o parte alta de bodegas industriales (`styleCode === 4`). |
| Cortina metálica | `materials.ts` → `emitWallShutterBox` | `ground` | `street_front`, `secondary_street` | `2.5–3.0 m` / cada `3.2–5.5 m` | `poisInside` comercial/taller o vía `roadClass <= 2` con vano `>= 2.8 m`. No en iglesias ni hospitales. |
| Faja / aviso comercial | `facade.ts` → `emitStorefrontBand` | `ground` | `street_front`, `secondary_street` | `2.9–3.65 m` | Sobre locales con `poisInside`. Omitir en fachadas traseras y medianeros. |
| Balcón hierro forjado | `facade.ts` → `emitIronBalcony` | `second`, `upper` | `street_front`, `secondary_street` | `0.0–1.0 m` del entrepiso / cada `3.4–5.6 m` | Solo si `floors >= 2` (2.5D) y holgura a vía vehicular `>= 0.8 m`. Nunca en 1° piso ni medianeros. |
| Alero con canes | `facade.ts` → `emitOverhangingEaves` | `top` | `street_front`, `secondary_street` | Borde superior | Solo en cubiertas inclinadas de teja (`casa_colonial_1_2`, `casa_ladrillo_barrial`). |
| Techo a dos aguas | `roofs.ts` → `emitPitchedRoofW/U` | `roof` | Completo | Sobre cornisa | `floors <= 3` y `styleCode` `0`/`1`/`3`; cumbrera paralela al eje mayor. No usar si `heightDm >= 150`. |
| Balaustrada y urnas | `facade.ts` → `emitBalustradeRun` | `top`, `roof` | `street_front`, `secondary_street` | Sobre entablamento | Solo `iglesia_patrimonial` y atrios/rampas patrimoniales. |
| Dentículos / casetones | `facade.ts` → `emitDentilCourse` | `top` | `street_front`, `secondary_street` | Bajo cornisa | Iglesias y casas coloniales; omitir si `heightDm < 42`. |
| Zócalo protector | `materials.ts` → `emitWallSoclePlinth` | `ground` | `street_front`, `secondary_street` | `0.0–1.5 m` | Especialmente útil en laderas para absorber pendientes junto a la acera. |
| Bajante de aguas lluvias | `materials.ts` → `emitWallDownspout` | `full_height` | `corner_bay`, extremos | Desde alero/azotea hasta acera | En juntas entre dos predios o esquinas; nunca frente a puertas o vitrinas. |
| Caja de contador | `materials.ts` → `emitWallMeterBox` | `ground` | `street_front`, `secondary_street` | `1.1–1.6 m` | 1 junto al acceso residencial o 1 cada `10 m`. Evitar en templos o vitrinas. |
| Reloj / cruz / pendón | `props.ts` → `emitClockDial` / `emitCrossFinial` / `emitHangingBanner` | `upper`, `top`, `roof` | `street_front` | Según torre/fachada | Solo hitos religiosos o cívicos confirmados por POI/nombre. |

#### Reglas de confianza para Google Open Buildings v3 y 2.5D

1. **Prioridad de altura**: usar `heightDm` cuando `heightSource === '2.5d'`; si un edificio patrimonial tiene altura 2.5D claramente subestimada por su cúpula/torre (ej. iglesias con `osmHeightDm` mayor), preferir contraste manual o regla de monumento.
2. **Huellas de relleno (`source === 'google_ob'`)**: si `obConfidence < 0.65`, mantener detalle mínimo (sin balcones salientes ni portales complejos) para evitar artefactos en anexos o techos mal segmentados.
3. **Caras medianeras (`party_wall`)**: detectar aristas a `< 0.6 m` de otro edificio vecino y **suprimir** ventanas, balcones, toldos y bajantes en esa cara.
4. **Holgura vial**: ningún balcón, alero, toldo ni escalinata puede invadir el ancho `widthM * 0.5` de una vía vehicular (`roadClass <= 3`).
5. **Clasificador puro disponible**: `classifyBuildingArchetypeHint(input)` en `src/world/streaming/geometry/landmarks/kit/buildingRules.ts` encapsula estas reglas listo para el futuro algoritmo (sin ejecutarse hoy en el streaming).

---

## 3. Sistema de vegetación y árboles basados en imágenes (`src/game3d/trees/vegetationCatalog.ts`)

### 3.1. Especies activas actuales (`TREE_SPECIES_LIST`, 8 × 3 = 24 modelos)

No se modifican para preservar cachés (`treeCache.ts`) y pruebas (`treeSystem.test.ts`):

| Especie | Zonas típicas | Espaciado | Ancho mín. acera | Notas |
| --- | --- | --- | --- | --- |
| `guayacan_amarillo` | `street`, `park`, `plaza` | `10–18 m` | `2.6 m` | Avenidas y parques soleados. |
| `guayacan_rosado` | `street`, `park`, `plaza` | `10–18 m` | `2.6 m` | Separadores viales y alamedas. |
| `saman` | `park`, `plaza` | `18–32 m` | — | Solo parques/plazas amplias (copa sombrilla). |
| `mango` | `street`, `park`, `courtyard` | `9–15 m` | `2.8 m` | Calles amplias, patios y barrios. |
| `urapan` | `street`, `hillside`, `riverbank`, `park` | `8–14 m` | `2.2 m` | Porte columnar para vías estrechas y laderas. |
| `palma` | `plaza`, `park`, `street` | `7–14 m` | `2.0 m` | Esquinas de parques principales y plazas cívicas. |
| `guadua` | `riverbank`, `hillside`, `park` | `3–6 m` | — | Quebradas y taludes húmedos (en macolla). |
| `arbusto` | `planter`, `park`, `plaza`, `hillside`, `courtyard` | `1.5–3.2 m` | — | Materas de concreto, bordes de sendero y jardines. |

### 3.2. Cómo guardar un nuevo árbol o planta generado desde una imagen

Cuando el usuario pida recrear un árbol, palma, arbusto o planta específico desde una foto:
1. **Regístralo en `CUSTOM_VEGETATION_LIBRARY`** dentro de `src/game3d/trees/vegetationCatalog.ts` usando la interfaz `CustomVegetationEntry` (`status: 'cataloged'`).
2. **Obligatorio completar:**
   - `id` único en `snake_case` (sin colisionar con `TREE_SPECIES_LIST`).
   - `sourceRef` (referencia exacta de la foto / lugar / fecha de Street View).
   - Parámetros compatibles 1:1 con `TreeSpeciesParams` (tronco, ramificación, `crownShape`, `barkColor`, `leafColor`, `flowerColor`, `leafSlot`, `flowerSlot`).
   - `placement` (`zoneTags`, `recommendedSpacingM`, `minSidewalkWidthM`, `curbSetbackM`, `soilPitRadiusM`, `trunkClearanceM`, `habitatNotes`).
3. **Valida** con `validateCustomVegetationEntry(entry)`.
4. **NO lo promuevas a `TREE_SPECIES_LIST` ni lo disperses por el mapa** hasta que el usuario lo solicite o se diseñe el algoritmo/bakeo futuro. Cuando llegue ese momento, `toTreeSpeciesParams(entry)` adapta directamente el registro para `treeGenerator.ts` y `treeImpostorBaker.ts`.

---

## 4. Regla de oro entre cuentas

1. Si mejoras un asset existente (puerta, balaustre, señal, bolardo, resalto, textura de pared o especie vegetal), hazlo en su módulo de `kit/` o en `vegetationCatalog.ts` — **nunca dupliques lógica dentro de un monumento**.
2. **No apliques assets automáticamente** a edificios, vías o tiles que el usuario no haya pedido remodelar todavía.
3. Antes de cerrar cualquier cambio en `kit/` o `vegetationCatalog.ts`, ejecuta `tsc --noEmit`, build de Vite y las pruebas existentes (`src/game3d/trees/treeSystem.test.ts` si se toca vegetación).
