# Plan "Red Vial" — vías del Valle de Aburrá sin errores

Este documento vive en `docs/aburra/RED_VIAL.md`. Toda instrucción de fase de AI Studio empieza con: *"Lee docs/aburra/PLAN.md, ESTADO.md y RED_VIAL.md"*. Si algo de este documento choca con un prompt, manda este documento.

---

## 1. Diagnóstico: por qué los errores no se acaban

Llevamos unas 10 rondas de arreglos sobre la geometría de vías. Cada ronda corrige lo que se ve en las capturas, pero aparecen errores nuevos en otros lugares. La causa no está en ningún parámetro: está en la **arquitectura**.

1. **Todo se calcula por tile, en el navegador y con heurísticas locales.** Cada tile de 500 m reconstruye en el momento: perfiles, cruces, corredores, puentes, muros, andenes y nivelación. Lo hace con datos recortados al tile y con un margen de vecinos. Así, cada elemento que cruza un borde se calcula dos veces con información distinta.
2. **Son capas de parches que dependen unas de otras.** `aburraGeometry.ts` tiene 8.270 líneas, `roadJunctions.ts` 3.148, más `roadCorridors.ts`, `bridgeSolver.ts` y `roadIntersections.ts`. Cada regla nueva (muros, corredores, rampas, recortes) se suma encima de las anteriores. Al tocar una, se rompe otra.
3. **No hay un modelo geométrico único.** Andenes, calzadas, cruces, islas y separadores se generan como cintas separadas y después se "recortan" entre sí. No existe una huella única de la red sobre la que se resten unas superficies de otras. Por eso hay andenes sobre la calzada, triángulos de pasto dentro de los cruces e islas inclinadas.
4. **El terreno es de superficie (DSM), no de suelo.** Terrarium z14 en Colombia mide techos, árboles y viaductos. Las vías se apoyan en lomas que no existen.
5. **Los niveles (puentes, intercambios, túneles) se tratan como una excepción.** Son 1.885 tramos en capa 1, 80 en capa 2, 9 en capa 3, 268 en capa -1 y 121 túneles. Las alturas se resuelven tramo por tramo, sin ver la red completa. Por eso salen tableros ondulados, losas superpuestas y rampas que no llegan.
6. **Los tests los escribe el mismo que escribe el código.** En dos ocasiones los umbrales se cumplieron "tapando" el problema (por ejemplo, con parches de muro). Falta un auditor independiente.

**Conclusión:** la solución definitiva no es otra ronda de reglas locales. Es **calcular la red vial una sola vez, de forma global y fuera del navegador**, como un **modelo único sin bordes de tile**, y dejar que el juego solo lo dibuje.

---

## 2. Decisión de arquitectura

Se crea una **capa nueva de datos, "red vial" (`public/maps/aburra/net/`)**. La genera un workflow de GitHub Actions a partir de los datos que **ya** están en el repo: los packs de tiles, `graph.bin.gz` y el manifest.

- **No es rehornear.** No toca los packs existentes ni descarga OSM ni Terrarium. Lee lo que hay y escribe archivos nuevos, igual que la capa de vegetación.
- Se procesa **todo el Valle como un solo mundo**: sin bordes de tile durante el cálculo. Al final, el resultado se corta en tiles con un recorte geométrico exacto. Por construcción, los bordes coinciden.
- El juego carga `net/` cuando existe y deja de ejecutar las heurísticas por tile. Mientras `net/` no exista, se sigue usando el camino actual (respaldo).
- Al final del plan se **borra** el camino viejo, unas 10.000 líneas.

**Presupuesto de archivos de AI Studio:** hoy hay 338 archivos públicos. `net/` agrega un archivo por supertile (166), más un índice: unos 505 en total. Con la capa de vegetación, unos 672. Está por debajo del límite de 1.000. Si hiciera falta, vegetación y red vial pueden compartir pack.

---

## 3. Contrato de invariantes (lo que significa "sin errores")

El auditor (Fase 0) mide cada invariante sobre **los 2.168 tiles**. Los umbrales viven en `tools/red-vial/umbrales.json`. **AI Studio no puede modificar ese archivo.** Solo se cambia a pedido explícito del usuario. Ningún test puede tener excepciones del tipo "salvo si está cubierto por X".

| ID | Invariante | Medida | Umbral final | Hoy (51 tiles de muestra) |
|---|---|---|---|---|
| I1 | Continuidad en bordes de tile | desnivel de superficie (calzada, cruce, andén, puente) en el mismo punto del mundo visto desde los dos tiles | 0 puntos con más de 1 cm | 40/829 con más de 5 cm, máx. 0.48 m |
| I2 | Terreno nunca sobre una superficie | muestreo cada 1 m en las huellas al nivel del suelo: terreno ≤ superficie − 3 cm | 0 | 12/1843 vértices de borde |
| I3 | Andén nunca sobre la calzada | área de andén ∩ área de calzada o cruce | 0 m² | 3.572 m² (0.52%) |
| I4 | Sin solapes en la misma capa | área de calzada ∩ calzada de otra arista que no sea un cruce compartido | 0 m² | sin medir (capturas 22_43, 23_39) |
| I5 | Uniones exactas | desnivel en todo borde compartido entre piezas (calzada–cruce, calzada–puente, andén–andén) | ≤ 1 cm | sin medir (huecos en las patas) |
| I6 | Perfil suave | cambio de pendiente cada 5 m ≤ 4% (vías 0-2) o 6% (3-4); pendiente ≤ máximo de la clase | 99.9% | sin medir globalmente |
| I7 | Gálibos | un tablero sobre una calzada está ≥ 5.5 m por encima; sobre agua, ≥ 1.5 m; un túnel está ≥ 6 m por debajo del terreno o de la superficie de encima | 0 violaciones | 11/51 tiles con tableros injustificados a más de 12 m |
| I8 | Puentes conectados | desnivel y hueco entre el tablero y su acceso | ≤ 1 cm y 0 cm | rampas que no llegan |
| I9 | Terreno sin saltos artificiales | aristas con salto > 4 m que no estaban en el DTM, salvo las que cruzan un muro modelado | 0 | 192 |
| I10 | Muros válidos | todo muro está a ≤ 0.5 m del borde exterior de una huella, es continuo, mide ≥ 8 m, no cruza ninguna superficie y no tiene remates en el borde de un tile | 0 violaciones | muros en pedazos y con remates en el borde |
| I11 | Agua coherente | triángulos de agua con pendiente ≤ 2%; agua nunca dibujada sobre una calzada (alcantarilla) | 0 | 0 inclinados; agua sobre la vía en 22_43 |
| I12 | Edificios fuera de las vías | huella de edificio ∩ calzada o cruce en la geometría final | 0 m² (salvo edificio-puente modelado) | 295/11.267 edificios con huella original sobre la vía |
| I13 | Senderos peatonales | clase 5 sin marcas, al ras del terreno (≤ 5 cm), sin muros | 0 violaciones | ok tras la última ronda |
| I14 | Geometría válida | sin NaN, sin triángulos degenerados (< 0.01 m²), sin polígonos autointersectados, normales hacia arriba en superficies transitables | 0 | sin medir |
| I15 | Cobertura | toda calle vehicular de OSM del tile tiene superficie (longitud dibujada / longitud OSM) | ≥ 99.5% | sin medir |
| I16 | DTM urbano | rugosidad del terreno en zonas urbanas planas (desviación estándar a 50 m) | −50% respecto al DSM | DSM sin filtrar |

---

## 4. Fases

Cada fase termina con una **puerta**: el auditor corre, ESTADO.md registra las cifras, y Claude mide por su cuenta antes de pasar a la siguiente. Ninguna fase empieza si la puerta anterior no pasó.

### Fase 0 — Auditor y congelamiento (sin cambiar geometría)

- `tools/red-vial/audit.ts`: mide I1–I16 con la geometría que se dibuja (no con datos intermedios). Tiene dos modos: `--muestra` (los 51 tiles de siempre: los que tienen más de 40 calles, uno de cada floor(total/50) en orden de clave, con sus 8 vecinos) y `--completo` (los 2.168 tiles, en un workflow manual `auditoria-red-vial.yml`).
- Salida: `docs/aburra/auditoria/<fecha>.json` y una tabla en ESTADO.md.
- `tools/red-vial/puntos-control.json`: lista de coordenadas reales de las capturas del usuario (tile y punto local) con el invariante que debe cumplirse en cada una. Es el conjunto de regresión visual.
- Inspector en el juego (menú de desarrollo): al apuntar muestra el id de la arista o el cruce, la clase, la capa, la altura de la superficie, la altura del terreno y el DTM. También tiene un modo "colorear por invariante violado".
- **Puerta F0:** el auditor reproduce las cifras de la tabla de arriba (±5%) en modo muestra.

### Fase 1 — DTM: terreno de suelo, global

Herramienta offline `tools/red-vial/dtm.ts`, ejecutada en el workflow `red-vial.yml`.

1. Une todas las cuadrículas de alturas en un **mosaico global** (40×72 tiles, 4 m por celda), con bordes idénticos.
2. **Máscara de objetos `M`:** huellas de edificios dilatadas 4 m; vías con `bridge=true` y todo `rail` con `bridge` o `layer>0` (viaducto del Metro), dilatados medio ancho + 8 m. Nada más (sin peso urbano ni densidad).
3. **Relleno armónico (Laplace) desde el suelo:** dentro de `M`, se resuelve la ecuación de Laplace (`∇²u = 0`) con condición de borde `u = DSM` en las celdas válidas fuera de `M` que tocan a `M`, mediante SOR determinista en orden fijo y tolerancia de 1 cm. `DTM = min(DSM, relleno)` (nunca sube).
4. **Tope por objeto:** la bajada en una celda no supera la altura del objeto que la cubre más 2 m (edificio: `heightDm/10`, o `floors*3` si no hay altura; puente o viaducto: 15 m). Fuera de `M`, la bajada es 0 exacto (salvo suavizado de borde y cauces).
5. **Suavizado del borde:** la bajada (`DSM - DTM`) se suaviza con un gaussiano de σ = 4 m solo hacia afuera de `M`, hasta 8 m de `M`, siempre limitada a la bajada original máxima del vecino.
6. **Cauces:** perfil del agua como mínimo acumulado aguas abajo del DSM a lo largo de la línea o eje mayor con suavizado de 10 m; profundidad máxima de corte 1.5 m en líneas y 3 m en polígonos (sumada al corte bajo puentes ya incluidos en `M`); taludes `1:1.5` solo dentro de 6 m de la orilla.
7. Salida: entrada `b_{ix}_{iz}` (`Uint16Array` 126×126 en cm de bajada `DSM - DTM`, con gzip) en los packs de `net/`, sin `tileOffsetsCm`; el juego calcula `DTM = h_ - b_/100`. Meta: `net/` ≤ 8 MB.
- **Puerta F1:** I16 cumple; los bordes coinciden exactamente entre tiles; fuera de `M` (y del borde/cauces) la bajada es 0 cm; nunca sube; en `0_21` (sin edificios) la bajada fuera de cauces es 0; `net/` ≤ 8 MB.

### Fase 2 — Topología global

Herramienta `tools/red-vial/topologia.ts`.

1. **Reensamblar las vías:** junta los `renderRoads` de todos los tiles por `osmId` en polilíneas globales. Los extremos que coinciden en un borde (≤ 5 cm) se unen. Se valida contra `graph.bin` (nodos y conectividad).
2. **Grafo de aristas:** una arista va entre dos nodos con grado ≠ 2 o con cambio de atributos (clase, ancho, capa, puente, sentido). Cada arista recibe un id estable: hash del osmId y de la posición de sus extremos.
3. **Limpieza:**
   - extremos libres de vías vehiculares a ≤ 8 m de otra calzada de la misma capa: se prolongan y forman una T;
   - nodos muy cercanos (distancia < suma de medios anchos + 4 m) se **agrupan en un solo cruce**;
   - las glorietas (`junction=roundabout` o anillos cerrados de un solo sentido con diámetro < 80 m) se marcan como glorieta;
   - las calzadas paralelas de un solo sentido (rumbo opuesto, separación entre bordes ≤ 8 m, solape ≥ 30 m) se emparejan como **corredor**, con un separador explícito;
   - los ramales (`*_link`) se marcan como rampa.
4. **Capas:** la capa efectiva de cada arista combina `layer`, `bridge` y `tunnel`. Se resuelven los cruces sin nodo compartido entre capas distintas: son pasos a desnivel, no cruces.
5. **Alcantarillas:** toda línea de agua que cruza una calzada de capa 0 sin puente pasa bajo la vía. Se registra el segmento oculto: ancho de la huella + 2 m.
- **Puerta F2:** 0 extremos libres a ≤ 8 m de una calzada; 0 pares de aristas de la misma capa que se cruzan sin cruce; cobertura I15 ≥ 99.5%; ids estables entre dos ejecuciones.

### Fase 3 — Perfil vertical global (optimización)

Herramienta `tools/red-vial/perfil.ts`.

- Incógnitas: altura de la superficie cada 5 m en cada arista, y una altura por cruce agrupado.
- Se minimiza:
  `Σ w_dtm·(y − DTM)²` (pegarse al suelo; w = 0 en tramos de puente y túnel)
  `+ λ·Σ (y_{i−1} − 2y_i + y_{i+1})²` (suavidad; λ según la clase)
- Con restricciones:
  - continuidad: los extremos de las aristas toman la altura de su cruce;
  - corredor: las calzadas pareadas tienen la misma altura en la sección transversal (± peralte);
  - pendiente máxima por clase: 0-1 → 8%, 2 → 12%, 3 → 25%, 4 → 30% (Medellín es empinada);
  - **gálibo:** en cada cruce a desnivel, `y_arriba − y_abajo ≥ 5.5 m` (calzada) o `≥ 1.5 m` sobre el agua; túnel: `y_terreno − y_túnel ≥ 6 m`;
  - un puente sin nada debajo queda a la altura de sus accesos.
- Método: mínimos cuadrados con restricciones de desigualdad mediante penalización iterativa (IRLS), o ADMM sobre el sistema disperso, por componente conexa. Es determinista, con un orden fijo y un número fijo de iteraciones.
- Salida: los perfiles (distancia, altura) por arista, cuantizados a 1 cm.
- **Puerta F3:** I6 e I7 cumplen al 100%; |y − DTM| tiene p95 ≤ 1.0 m al nivel del suelo; 0 violaciones de continuidad.

### Fase 4 — Huellas planas con operaciones booleanas

Herramienta `tools/red-vial/huellas.ts`, con una librería de recorte robusta (por ejemplo `clipper2-js`, con coordenadas enteras en mm).

1. **Calzadas:** cada arista se ensancha según su ancho (offset de polilínea con límite de inglete). Los corredores generan un **separador** (polígono) entre sus calzadas.
2. **Cruces:** unión de las calzadas de las patas dentro del radio del grupo. Se redondean las esquinas con un radio según la clase (vehicular 3–8 m) mediante una apertura morfológica del polígono (offset −r, +r). Se restan las islas o separadores que existan. Las glorietas tienen anillo e isla central.
3. **Calzada total por capa:** C_capa = unión de calzadas y cruces de esa capa.
4. **Andenes:** A = buffer(C₀, ancho del andén) − C₀ − huellas de edificios − agua. Solo para las clases 1-3 al nivel del suelo y en los tableros de puente (andén del puente). Se eliminan las piezas de menos de 1 m de ancho o 2 m² de área. Por construcción, **un andén nunca toca la calzada**: así se cumple I3 sin necesidad de arreglarlo después.
5. **Separadores e islas:** pasto o concreto, a la altura de la calzada más el bordillo.
6. **Edificios:** huella final = huella − buffer(C₀ ∪ A, 0.3 m). Si de un edificio quedan 2 piezas grandes a los lados de una vía, se modela como edificio-puente (desde 5.5 m de altura). Si queda menos del 60% de la huella, el edificio se omite.
7. **Recorte por tile:** cada polígono global se intersecta con el cuadrado exacto del tile. Los vértices del borde salen del mismo cálculo global, así que coinciden en los dos tiles.
- **Puerta F4:** I3, I4 e I12 dan 0; polígonos válidos (I14); el área de calzada por tile coincide con la suma de longitud × ancho ±3%.

### Fase 5 — Superficie 3D

Herramienta `tools/red-vial/superficie.ts`.

1. **Triangulación** de cada polígono con Delaunay restringido (por ejemplo `cdt2d` o `poly2tri`), con puntos internos cada 4 m (2 m en curvas y cruces), para que la superficie siga el perfil.
2. **Alturas:**
   - calzada: el perfil de su arista en la proyección del punto, más el peralte (pendiente transversal según la curvatura, como máximo 6%);
   - cruce: **interpolación armónica** (Laplace) desde las alturas de sus bordes, que son las patas. No es un plano, así que no hay escalones;
   - andén: la altura del borde de calzada más cercano más 15 cm (bordillo); en los tableros, igual;
   - separador o isla: la altura de la calzada más el bordillo.
3. **Bordillos:** caras verticales donde se tocan el andén y la calzada (15 cm), generadas a partir de los bordes compartidos de los polígonos.
4. **Unión exacta:** las piezas vecinas comparten vértices idénticos (I5).
- **Puerta F5:** I5 ≤ 1 cm; I1 = 0 (comparando la malla de los dos tiles); I6 en la malla.

### Fase 6 — Terreno conformado y muros

Herramienta `tools/red-vial/terreno.ts`, sobre el mosaico global.

1. Dentro de las huellas al nivel del suelo (calzada, cruce, andén, separador): terreno = superficie − 5 cm, en todos los vértices cuyos triángulos tocan la huella. Se mide con la malla real, de modo que ningún triángulo asoma (I2).
2. Fuera de ellas: **envolvente con pendiente limitada**, calculada con una transformada de distancia sobre todo el mosaico. Terreno = clamp(DTM, superficie − 1.5·d, superficie + 1·d), donde d es la distancia a la huella (relleno 1:1.5, corte 1:1).
3. **Muros:** solo donde el talud chocaría con la huella de un edificio, con otra vía, o la diferencia supera 6 m. Se extraen como polilíneas continuas del borde de la huella, con histéresis y un mínimo de 8 m. Son globales, así que no hay remates en los bordes de tile. Altura máxima 8 m: si haría falta más, el perfil de F3 se vuelve a resolver con un peso mayor en w_dtm en esa zona (iteración F3↔F6, como máximo 3 veces).
4. Salida: la cuadrícula del terreno final por tile (reemplaza a la nivelación del navegador), más los muros por tile, recortados exactamente.
- **Puerta F6:** I2, I9 e I10 dan 0; bordes del terreno idénticos entre tiles.

### Fase 7 — Puentes, túneles, intercambios y alcantarillas

1. **Tableros:** son la superficie de F5 en la capa > 0. Por debajo se agrega la estructura: viga de 1.2 m de canto, barandas y juntas en los estribos.
2. **Pilas:** separadas 20–30 m, solo si la luz es > 20 m y la altura > 3 m. Nunca sobre una calzada, un andén ni un cauce: se mueven al separador o al borde, o se aumenta la luz.
3. **Estribos:** muro frontal donde el tablero toca el terreno.
4. **Túneles:** la superficie de capa < 0 no se dibuja bajo el terreno; tiene portales (marco de concreto) en las bocas, y el terreno de encima no se modifica.
5. **Alcantarillas:** el agua no se dibuja en el segmento oculto (F2); se agrega un cabezal de concreto a cada lado.
- **Puerta F7:** I7, I8 e I11 dan 0; puntos de control de intercambios (22_38, 22_40, 22_41, 21_38) sin solapes (I4 por capa).

### Fase 8 — Integración en el juego

1. **Formato** (`net/n_{sx}_{sz}.bin`, ABPK como los packs actuales), con entradas por tile:
   - `d_` DTM final (Int16 cm);
   - `s_` mallas de superficie por material (calzada, cruce, andén, separador, bordillo, tablero, estructura, muro, sendero), con posiciones Float32 locales, índices Uint32 y UV;
   - `m_` marcas viales: líneas de carril, cebras y flechas, generadas desde las aristas y los cruces;
   - `p_` anclas de props: semáforos, postes, señales y pilas;
   - `g_` red de carriles para el tráfico y la navegación peatonal (aristas con carriles y sentido; cruces con conexiones de giro).
2. **Streaming:** el worker de geometría lee `net/` y arma los BufferGeometry sin heurísticas. La colisión y el índice de superficies salen de las **mismas** mallas.
3. Bandera `useRedVial` (por defecto activa si existe `net/index.json`), y el camino viejo queda como respaldo durante una versión.
4. El tráfico, los peatones, el minimapa y la policía usan `g_` en lugar de reconstruir carriles por tile.
- **Puerta F8:** el auditor completo da todos los invariantes en verde, usando la geometría del juego; rendimiento igual o mejor que hoy (ms por tile en el worker y KB por tile).

### Fase 9 — Limpieza

- Se borra el camino heurístico: generación de perfiles, cruces, corredores, `bridgeSolver`, muros y andenes en `aburraGeometry.ts`, `roadJunctions.ts`, `roadCorridors.ts` y `roadIntersections.ts`. Quedan solo los lectores y el ensamblado de mallas.
- El workflow `red-vial.yml` queda documentado para regenerar `net/` si algún día cambian los datos.
- **Puerta F9:** el auditor completo da verde; tsc limpio; los tests del juego no cambian (salvo los de geometría vieja, que se borran).

---

## 5. Reglas de trabajo (para no repetir errores)

1. **Una fase por prompt, y a veces varios prompts por fase.** No se mezclan fases.
2. **Los umbrales no se tocan** (`umbrales.json`). Si un invariante no se puede cumplir, se escribe en ESTADO.md con la causa y se pide una decisión. No se maquilla.
3. **Prohibido tapar:** nada de "si falla, poner un muro, un faldón, un parche o un hull". Si aparece un caso degenerado, se corrige en la etapa que lo produce.
4. **Todo es determinista:** la misma entrada da el mismo resultado byte por byte (se ordena por id, con iteraciones fijas y sin Math.random).
5. **Medición independiente:** al cerrar cada fase, Claude corre su propio auditor sobre el repo y compara con lo que reporta ESTADO.md.
6. **Los datos generados solo llegan por PR del workflow**, revisado y mergeado por el usuario, igual que con el horneado.
7. **Rendimiento:** las herramientas offline deben terminar en menos de 60 minutos en Actions para todo el Valle. Si no, se paralelizan por componente o por región, con resultados idénticos.

---

## 6. Prompts por fase

**F0 (auditor):**
> Lee docs/aburra/PLAN.md, ESTADO.md y RED_VIAL.md. Ejecuta solo la Fase 0 de RED_VIAL.md: crea tools/red-vial/audit.ts (modos --muestra y --completo), tools/red-vial/umbrales.json con los umbrales finales de la tabla de la sección 3, tools/red-vial/puntos-control.json con los puntos de las capturas que te paso abajo, el workflow manual auditoria-red-vial.yml (modo completo, sube el JSON como artefacto) y el inspector y el modo "colorear por invariante" en el menú de desarrollo. No cambies ninguna geometría. Mide sobre la geometría que se dibuja (bundle completo con los 8 vecinos). Escribe la tabla de resultados en ESTADO.md. Puntos de control: [pegar la lista de coordenadas].

**F1–F9:** se redactan al cerrar la fase anterior, con sus cifras reales. Cada una dice: "Ejecuta solo la Fase N de RED_VIAL.md", más los detalles de la puerta.