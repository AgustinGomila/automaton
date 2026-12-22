# Optimizaciones de Rendimiento — Motores

Registro de micro-optimizaciones aplicadas a los motores del autómata, con sus mediciones
antes/después. Toda optimización se valida con [`benchmark.html`](../benchmark.html), que
mide *step avg/p95*, *render avg*, *+ GPU* y *gen/s* por motor con warm-up configurable sobre
grids de 200² a 1600×850 y volúmenes de 64³ a 192³.

## Metodología

- **Banco**: `benchmark.html` (navegador) o un micro-benchmark Node equivalente que importa
  los motores reales. El proyecto no tiene `package.json`; para correr en Node se crea uno
  temporal con `{"type":"module"}` y se elimina al terminar.
- **Configuración de referencia**: 400×400, warm-up 20, 200 pasos medidos, misma semilla
  determinista en las corridas *antes* y *después*, ≥2 repeticiones.
- **`benchmark.html`** corre cada motor con su renderer real y el bookkeeping por paso de la
  app (actividad, marcas dirty), sobre un grid sembrado con PRNG (campo *Seed*). La columna
  *Population* (población final) debe coincidir entre corridas con la misma semilla: es el
  chequeo de paridad. *Render* elige entre render completo (`markAllDirty()` por frame) y
  dirty como en la app; *Zoom* cambia el path (p. ej. Hex por píxeles hasta radio 3).
- **Modos de volumen en `benchmark.html`**: *Volume* elige el lado. Los 3D avanzan 150
  generaciones sin medir antes del warm-up, porque el paso cuesta según lo poblado que esté
  el volumen. *Render* es solo CPU en WebGL2; *+ GPU* es el render hasta leer un píxel, medido
  aparte al final. Lenia 3D y *Conway (worker)* miden la ida y vuelta al worker.
- **Criterio de aceptación**: mejora medible y reproducible en *step* y/o *gen/s*.
- **Render en canvas**: se valida en el navegador (overlay de perf, tecla I). Un canvas
  simulado en Node sirve para verificar qué se dibuja, no el costo de rasterización
  (ver *Hex — un `Path2D` por color* en *Evaluadas y descartadas*).

## Contexto

Los motores no eran homogéneos. Hex, Triangle y el worker estándar
(`scripts/infrastructure/workers/automaton-worker.js`) ya usaban *lookup tables* `Uint8Array`
indexadas por número de vecinos, pero el motor estándar (`rule-engine.js`) y Generations
seguían usando `Set.has()` en el bucle más caliente. La estrategia general es **propagar el
patrón ya probado en el codebase a los motores rezagados**.

---

## Changelog

### 2026-06 — Tier 1 #1: `rule-engine.js` — `Set.has()` → lookup tables

El motor estándar (Conway, HighLife, Day & Night, y toda regla B/S) evaluaba
`this._survivalSet.has(n)` / `this._birthSet.has(n)` **por celda** en `nextGenerationMoore`
y `computeNextState`.

**Cambio:**

- `_birthSet`/`_survivalSet` → `_birthLUT`/`_survivalLUT` (`Uint8Array(441)`), construidas en
  `setRule()`. Tamaño 441 = máx. de vecinos Moore con el radio máximo (10), por lo que el
  *general-path* nunca lee fuera de rango.
- Hot-loop: `current ? sLUT[n] : bLUT[n]` en lugar de `Set.has(n)`.
- LUT cacheadas en variables locales fuera del doble bucle.

**Resultado (Conway 400×400):**

| Métrica  | Antes (Set) | Después (LUT) | Mejora   |
|----------|-------------|---------------|----------|
| step avg | ~3.10 ms    | ~2.07 ms      | **−33%** |
| gen/s    | ~322        | ~484          | **+50%** |

### 2026-06 — Tier 1 #2: `generations-engine.js` — eliminar `Set` por step + LUT

`step()` asignaba **dos `new Set()` por generación** (`new Set(this.birth)`,
`new Set(this.survival)`) además de usar `Set.has()` en el hot-loop — allocations y presión
de GC en cada frame.

**Cambio:**

- LUT `Uint8Array(9)` (`_birthLUT`/`_survivalLUT`) construidas una vez en `activate()`
  (Generations fija la regla siempre vía `activate`, no hay *setRule* en caliente).
- Hot-loop usa las LUT; cero allocations por step.

**Resultado (Generations B36/S23/C4 400×400):**

| Métrica  | Antes (Set ×2) | Después (LUT) | Mejora   |
|----------|----------------|---------------|----------|
| step avg | ~2.55 ms       | ~1.96 ms      | **−23%** |
| gen/s    | ~392           | ~509          | **+30%** |

> Nota: estos tiempos de *step* aún incluyen la segunda pasada N² de `countPopulation()`
> (resuelto en #4), por lo que la mejora real del bucle de regla es mayor que el %
> mostrado — el costo fijo del recuento de población diluye el porcentaje.

### 2026-08 — Tier 3: `generations-engine.js` — punteros de columna hoisteados + conteo inline

`step()` invocaba `_countAliveNeighbors(sg, gw, gh, x, xm, xp, y, ym, yp)` **por celda**
(N² = 160 000 llamadas/step en 400²). El helper re-indexaba `sg[xm]`, `sg[x]`, `sg[xp]`
en cada una de las `gh` filas, pese a que esas columnas dependen solo de `x`.

**Cambio:**

- Punteros de columna `colM`/`col`/`colP` (más `backCol`/`gridCol` y `xBase = x*gh`)
  hoisteados al bucle exterior — se calculan una vez por columna, no por celda.
- Conteo de vecinos **inline** en `step()` sobre esos punteros (elimina la llamada al
  helper y su re-indexado); `_countAliveNeighbors` borrado (quedó sin llamadores).
- `cur === 0 || cur === 1` → `cur <= 1` (el estado es `Uint8`, siempre ≥ 0).

**Correctitud:** verificada con paridad A/B (baseline vs. optimizado, misma semilla) —
100 pasos con población y nº de celdas cambiadas idénticos en cada paso.

**Resultado (Generations B36/S23/C4 400×400, medido con corridas intercaladas para
neutralizar el warm-up del JIT):**

| Métrica  | Antes    | Después  | Mejora   |
|----------|----------|----------|----------|
| step avg | ~1.99 ms | ~1.76 ms | **−12%** |
| gen/s    | ~506     | ~569     | **+12%** |

### 2026-06 — Tier 2 #4: `cellular-automaton.js` — población incremental

`core.step()` llamaba a `gridManager.countPopulation()` (una pasada N² completa) en
**cada** generación, además del N² del propio bucle de regla — duplicando el trabajo.

**Cambio:**

- El core mantiene `_population` con un flag `_populationValid`. `step()` con baseline
  válido solo suma el delta `births - deaths` (que el bucle de regla ya calcula); si el
  baseline es inválido, el recuento post-swap es directamente la población nueva.
- `invalidatePopulation()` / `getPopulation()` (recuento perezoso y cacheado).
- Invalidación en `setCell`, `resize`, `deserialize`; `clear` fija población 0.
- `automaton.updateStats()` invalida el baseline — es el único lector de población
  *fuera* del hot-loop estándar (ediciones, resize, modos especiales), así que toda
  mutación del grid fuerza un recuento único en el siguiente step. `checkLimits()` usa
  `core.getPopulation()` cacheado. El *shift* toroidal preserva la población, no invalida.

**Correctitud:** verificada comparando la población incremental contra
`countPopulation()` real en cada step (100 steps, cero desajustes).

**Resultado (Conway 400×400, sobre el motor ya con LUT):**

| Métrica  | Antes (#1) | Después (#4) | Mejora   |
|----------|------------|--------------|----------|
| step avg | ~1.96 ms   | ~1.83 ms     | **−7%**  |
| gen/s    | ~494       | ~547         | **+11%** |

> Acumulado vs. la versión original con `Set`: **~322 → ~547 gen/s (+70%)**.

### 2026-12 — Modos especiales a 9x/10x en pantalla completa

**Síntoma:** RD-2D (y en menor medida el resto de los modos especiales) se reproducía
entrecortado a 9x/10x con zoom 1x en pantalla completa; bajando a 8x o subiendo el zoom
desaparecía. Los modos especiales corren en el hilo principal con N fijo por frame
(7x–10x: 2/4/8/16 pasos), así que todo costo por paso se multiplicaba por N, y con zoom
mayor el grid (autofit) es más chico.

**Medición:** micro-benchmark Node sobre una copia de `scripts/` (fuera del repo, con
`{"type":"module"}`), grid **1600×850** (≈ pantalla completa a zoom 1x) y 800×425. Cada
cambio se validó con paridad A/B contra la versión anterior antes de medir.

#### RD-2D — sin recorridos N² extra por paso (`rd2d-engine.js`)

`step()` terminaba con `_syncToAutomatonGrid()`: un recorrido N² que leía
`this.automaton.grid` **por celda**, atravesando la cadena de getters
`ctx → automaton → core?.gridManager?.grid` (~38 de los ~44 ms del paso). Además
`updateStats()` recontaba la población con otro N².

**Cambio:** el hot-loop del XOR escribe el grid binario y cuenta la población en la misma
pasada (grid cacheado fuera del doble bucle); `getPopulation()` la reporta a
`_describeStep`, como Generations. **Paridad:** 8 escenarios × 600 gens.

| Grid     | Antes (ms/paso) | Después (ms/paso) | Mejora  |
|----------|-----------------|-------------------|---------|
| 1600×850 | 43.5–48.6       | 5.9–8.0           | **~7×** |
| 800×425  | 11.6–14.0       | 1.6–2.8           | **~6×** |

#### Batch de modos especiales — stats una vez por frame (`automaton.js`)

`_advanceEngineMode()` llamaba a `updateStats()` en cada paso: recuento N² del core + evento
`STATS_UPDATED` (display y, si visible, redibujo del gráfico de población). En los motores
de paso casi gratis era la mayor parte del costo (1600×850):

| Modo           | Paso     | Recuento | % del costo |
|----------------|----------|----------|-------------|
| Langton        | 0.002 ms | 0.99 ms  | ~100%       |
| Wolfram        | 0.16 ms  | 1.18 ms  | 88%         |
| Ulam-Warburton | 0.47 ms  | 1.03 ms  | 69%         |
| WireWorld      | 5.07 ms  | 1.09 ms  | 18%         |

**Cambio:** en el batch solo se invalida el baseline de población (O(1), para que
`checkLimits()` siga siendo correcto con límite por población) y se emite un único
`updateStats()` al final, como la ruta worker. A 7x–10x el gráfico de población recibe una
muestra por frame en lugar de una por generación.

#### Batch de modos especiales — tope por tiempo (`automaton.js`, `config.js`)

Sin worker no hay paralelismo: pasos y render comparten el frame. En la banda de máxima
velocidad el batch corta cuando un paso más (al costo medio del batch) no entra en
`AppConfig.WORKER.MAIN_THREAD_FRAME_MS` (12 ms) menos el costo de stats + render (EMA).
Siempre al menos un paso; cada nivel usa `min(N_nivel, lo que entra)`. El overlay de perf
mide ahora el batch completo y reporta los pasos reales en *N/frame*.

**Compromiso:** en grids grandes se gana cadencia a costa de gen/s (RD-2D 1600×850 a 10x:
~140 gen/s a ~9 fps → ~60 gen/s a ~60 fps) y 7x–10x convergen, como en la ruta worker.

#### Efecto de actividad — listas en typed arrays (`grid-renderer.js`)

`updateActivityAges()` hacía un `add` y un `delete` sobre dos `Set` por celda cambiada,
más un `getCell()` vía core. **Cambio:** listas densas `Uint32Array` (crecen al doble) +
flags de pertenencia `Uint8Array`; las entradas de celdas que cambian antes de expirar
quedan obsoletas y se descartan en el barrido (edad ≥ cooldown) sin marcar dirty, igual que
el `delete` anterior. Estado leído de `getGridColumns()`. **Paridad:** 1600 llamadas.

| RD-2D 1600×850 (cambios/paso) | Antes   | Después | Mejora  |
|-------------------------------|---------|---------|---------|
| ~7k                           | 1.05 ms | 0.37 ms | **~3×** |
| ~45k                          | 9.38 ms | 2.76 ms | **~3×** |

#### Render por paleta de estados (`grid-renderer.js` + motores con `colorProvider`)

RD-2D, Langton, WireWorld y Generations colorean como `palette[stateGrid[x][y]]`, pero el
path pixel lo resolvía con un callback por celda (división/módulo, `?.`, lookup del string
CSS en un `Map`, `getCell()`); con `colorProvider` el path WASM está desactivado.
**Cambio:** `setColorProvider(fn, {columns, palette})` — la paleta se convierte a
`Uint32Array` una vez por frame y se leen las columnas de estado directo. El callback se
conserva para los paths `fillRect`. **Paridad:** buffer de píxeles idéntico en 1920 frames
(4 motores × 1/2 px por celda × actividad on/off).

| 1600×850                  | Antes   | Después | Mejora   |
|---------------------------|---------|---------|----------|
| RD-2D render completo     | 20.5 ms | 9.5 ms  | **2.2×** |
| WireWorld render completo | 29.9 ms | 8.6 ms  | **3.5×** |
| RD-2D render dirty (~92k) | 3.4 ms  | 1.9 ms  | **1.8×** |

#### Hex — step column-major, índices empaquetados, actividad sin `Set`

`_describeHexStep` corre siempre `_stepSync()` en el hilo principal (no pasa por `step()` ni
por el worker). **Cambios:** loop column-major acorde al layout `grid[c][r]` (el row-major
saltaba de array en cada celda) con población inline (`getPopulation()`, antes
`countPopulation()` N² por paso); `_changedCells` empaquetadas `(c << 16) | r` (ver #3 en
*Evaluadas y descartadas*); `HexRenderer.updateActivityAges` con el mismo esquema de listas.
**Paridad:** motor + renderer, 3000 pasos (pares/impares, wrap/bounded, pasos con >20% de
cambios, `resetActivity`).

| Paso Hex completo (step + actividad + población) | Antes   | Después  | Mejora    |
|--------------------------------------------------|---------|----------|-----------|
| 800×425                                          | 10.3 ms | 5.7 ms   | **1.8×**  |
| 1600×850                                         | ~59 ms  | 24–25 ms | **~2.4×** |

### 2026-12 (II) — WASM con paleta, dirty tracking y render de Hex

Segunda tanda sobre los pendientes de la primera. Misma metodología (Node sobre una copia
de `scripts/`, paridad A/B antes de medir), salvo el render de Hex: el costo de rasterizar
en canvas **solo se puede medir en el navegador** (overlay de perf, tecla I). En Node el
canvas es simulado y la paridad confirma *qué* se dibuja, no *cuánto cuesta*.

#### WASM con paleta de estados (`grid-fill.wat`, `wasm-renderer.js`, `grid-renderer.js`)

La fuente WAT que citaba `wasm-renderer.js` nunca estuvo en el repo: se recuperó del
binario (wabt) y se versiona en `scripts/rendering/grid-fill.wat`.

- `fill_full`/`fill_dirty` aceptan `state` + `pal`: con paleta, la celda toma
  `pal[state[i]]` si es ≠ 0 y si no el color base. RD-2D, Langton, WireWorld y
  Generations pasan a WASM.
- Color **inline** en ambos exports y fast path `cs = 1`: una llamada por celda
  duplicaba el costo (V8 no inlinea WASM de forma fiable). Sin paleta, el módulo nuevo es
  más rápido que el original (`fill_full` 1600×850: ~8.2 → ~6.4 ms).
- **Bug corregido:** `dirtyBase = pixBytes + 3·gw·gh` no estaba alineado a 4 si `gw·gh`
  no era múltiplo de 4 → el `Uint32Array` lanzaba, `_init()` lo atrapaba y **WASM quedaba
  desactivado en silencio en ~50% de los tamaños de grid** (autofit). Offsets alineados.
- **Framebuffer único** JS/WASM: el render completo usa WASM; el dirty usa WASM solo desde
  `RENDER.WASM_DIRTY_MIN_FRACTION` (5%), porque `fill_dirty` sincroniza grid, actividad y
  estado completos (O(N)) y con pocas celdas JS es más rápido. Cruce medido: ~3.7% con
  celdas dispersas, >7% con celdas agrupadas.

**Paridad:** módulo nuevo sin paleta vs. anterior (540 casos, píxeles + bbox); WASM vs. JS
con paleta, píxeles idénticos en 3200 frames.

| 1600×850, render completo | JS      | WASM    | Mejora   |
|---------------------------|---------|---------|----------|
| RD-2D                     | ~9.2 ms | ~4.9 ms | **1.9×** |
| WireWorld                 | ~8.6 ms | ~4.8 ms | **1.8×** |

#### Dirty tracking — `DirtySet` en lugar de `Set` (`utils/dirty-set.js`, `grid-renderer.js`)

Lista densa `Uint32Array` + flag `Uint8Array` por celda: `add`/`has` O(1), `clear`
O(size), recorrido secuencial. `WasmRenderer.fillDirty` copia los índices con `set()`.

| 1600×850                                | `Set`        | `DirtySet`  |
|-----------------------------------------|--------------|-------------|
| 92k marcas (add + recorrido + clear)    | 6.5 ms       | 0.6 ms      |
| Frame RD-2D (step + actividad + render) | 11.7–18.1 ms | 8.3–11.4 ms |

#### Hex — renderer sin dirty tracking

`HexRenderer.render()` siempre repinta completo (el render parcial dejaba artefactos de
borde): el `Set` de dirty solo se escribía (~157k `add` por paso). `markDirty*` quedan como
no-ops; `_renderDirty()`/`_drawCellDirty()` eran código muerto. Paso Hex 1600×850:
26–29 → 13.8 ms.

#### Hex — worker eliminado

`HexEngine` creaba y sincronizaba un `HexWorkerManager`, pero el batch siempre avanza Hex
con `_stepSync()` en el hilo principal: el worker nunca recibía un `step`. Medido en el
navegador, step ~2.4 ms vs. render ~19–26 ms: integrarlo no compensaba. Eliminados
`hex-worker.js` y `hex-worker-manager.js`.

#### Hex — path pixel con hexágonos chicos (`hex-renderer.js`)

Con radio ≤ `RENDER.HEX_PIXEL_PATH_MAX_SIZE` (3) se pinta por píxeles: mapa píxel→celda
precalculado por geometría (teselación exacta odd-r; el ancho √3·size no es entero, así que
no sirve una plantilla única), color por celda con una LUT sin ramas y un único
`putImageData`. Sin antialiasing. **Verificado** contra búsqueda exhaustiva de hexágonos y
color por píxel en Node; **medido** en el navegador:

| Hex, pantalla completa, zoom 1x, 10x | Antes (vectorial) | Después (pixel) |
|--------------------------------------|-------------------|-----------------|
| render                               | ~19–26 ms         | **~2.3 ms**     |
| fps                                  | 21–34             | **61**          |

#### Fix — colores de actividad pegados (Hex y Triangle)

Con >20% de cambios ambos renderers saltean el efecto de actividad, pero vaciaban las
listas/`Set` sin restaurar las edades: esas celdas quedaban con *born/dying* fijo. Ahora
vuelven a la edad `cooldown`. Con cambios oscilantes: celdas pegadas en 372/400 pasos → 0.

### 2026-12 (III) — Triangle renderiza con WebGL2

El benchmark (ya con el path real de cada motor) mostró a Triangle como el modo más caro
por lejos: **render ~217–258 ms** a 400². La causa: `TriangleWebGL2Renderer` nunca se
usaba. `#canvas` ya tiene un contexto 2D (de `GridRenderer`), así que
`getContext('webgl2')` devolvía `null`; y aun con WebGL2 caía a Canvas 2D si el efecto de
actividad estaba activo (el default). Triangle se pintaba siempre con un `fill()` de
`Path2D` por triángulo.

**Cambio** (`triangle-webgl2-renderer.js` reescrito):

- Canvas WebGL **propio**, superpuesto a `#canvas` con `pointer-events:none`; `#canvas`
  conserva layout, eventos y la escala de `getCellFromMouse`.
- Instancing: un `uint32` por triángulo visible, `(q·rows + r)·4 + color`; el vertex
  shader deriva `(q, r)` y la orientación con la geometría de `TriangleRenderer`.
- Actividad born/dying con listas densas + flags (esquema de `HexRenderer`), sin `Set`.
- Grilla en overlay 2D, redibujada solo al cambiar. Fallback a Canvas 2D sobre `#canvas`
  si WebGL2 no inicializa o se pierde el contexto.
- Bugs del renderer anterior que nunca se habían visto: orientación de los triángulos
  invertida, tope fijo de 160k celdas, recorrido por filas sobre un grid por columnas.
  El worker de Triangle devolvía las celdas cambiadas como `{x, y}`; ahora empaquetadas.

**Paridad:** contra `TriangleRenderer`, mismo grid, color en el centroide de cada
triángulo (vivas, born, dying, cooldown vencido, destroboscopio) y celda resuelta por el
mouse: 0 diferencias en 7 configuraciones (Chrome headless, WebGL por software). Difieren
solo píxeles de borde: Canvas 2D aplica antialiasing, WebGL pinta bordes nítidos (como el
path pixel de Hex). Poblaciones del benchmark idénticas antes/después.

**Resultado (navegador, `benchmark.html` 400×400, zoom 1):**

| ETA      | Render antes | Render después | Mejora   | Paso antes | Paso después |
|----------|--------------|----------------|----------|------------|--------------|
| Rule 50  | 216.7 ms     | 1.42 ms        | **153×** | 11.7 ms    | 4.55 ms      |
| Rule 110 | 258.4 ms     | 1.52 ms        | **170×** | 23.2 ms    | 6.66 ms      |

El paso del benchmark incluye el bookkeeping del renderer (actividad y marcas dirty, que
eran dos `Set` por celda cambiada). En la app, pantalla completa a 10x: **42 fps, render
3.8 ms, frame 24.5 ms** — el render dejó de ser el cuello de botella (ver *Pendientes*).

### 2026-12 (IV) — Vecindades sin fastpath: conteo de todo el grid

Todo lo que no es Moore radio 1 (Moore r2–r10, Von Neumann, vecindades custom) pasaba por
el path genérico: `countNeighbors(x, y, getCell)` **por celda**, que recorre objetos
`{dx, dy}`, aplica dos `%` por vecino y lee cada vecino vía callback
(`gridManager.getCell`). El costo crece con K vecinos (48 en r3, 440 en r10). El
benchmark lo hizo visible: Conway r3 a 400² medía **~60 ms/paso** contra ~2 ms de r1. El
worker estándar (grids ≥ 600) tenía el mismo esquema.

**Cambio** (`neighborhood-calculator.js`, `rule-engine.js`, `cellular-automaton.js` y una
copia en `automaton-worker.js`): primero se cuentan los vecinos de todo el grid en un
`Uint16Array`, después se aplica la regla (`RuleEngine.nextGenerationFromCounts`).

- **Caja Moore de radio r** (o custom que sea la caja completa): suma separable con
  ventanas deslizantes, vertical por columna y luego horizontal sobre columnas. **O(N)
  para cualquier radio.**
- **Resto** (Von Neumann, custom): por cada offset se suma la columna fuente desplazada;
  el wrap se resuelve una vez por columna y partiendo el rango de y en tramos, sin `%` ni
  callbacks en el bucle interno. O(N·K) con costo por vecino mucho menor.

**Paridad:** conteo directo contra `countNeighbors()` celda a celda y evolución de 25
pasos contra la versión anterior — Moore r1–r10, Von Neumann r1–r4, 11 vecindades custom
(3 de caja completa), los 4 modos de wrap, grids no cuadrados y ventana mayor que el eje
(r10 en 20×20): **10 400 chequeos, 0 diferencias**. Worker nuevo contra core nuevo: celdas
cambiadas, valores y población idénticos (280 chequeos).

**Bug corregido en el worker:** sus tablas de regla tenían 9 entradas; con radio > 1 un
conteo ≥ 9 leía `undefined`, que se guardaba como 0 (resultado correcto de casualidad,
las reglas solo admiten 0–8) pero `undefined !== 0` reportaba como *cambiada* una celda
muerta que seguía muerta: repintes espurios. Ahora miden 441, como `RuleEngine.LUT_SIZE`.

**Resultado (Node, B3/S23, wrap toroidal, corridas intercaladas, mediana de 3):**

| Core, ms/paso  | 400×400 antes | después | Mejora   | 800×425 antes | después | Mejora   |
|----------------|---------------|---------|----------|---------------|---------|----------|
| Moore r2       | 27.9          | 1.65    | **17×**  | 59.2          | 3.34    | **18×**  |
| Moore r3       | 52.8          | 1.51    | **35×**  | 112.0         | 3.07    | **36×**  |
| Moore r5       | 128.4         | 1.45    | **89×**  | 273.9         | 3.06    | **90×**  |
| Moore r10      | 468.5         | 1.39    | **337×** | 1139.0        | 2.90    | **393×** |
| Von Neumann r1 | 6.26          | 1.74    | **3.6×** | 13.2          | 3.54    | **3.7×** |
| Von Neumann r2 | 14.9          | 3.20    | **4.6×** | 33.6          | 6.57    | **5.1×** |
| Von Neumann r3 | 27.6          | 5.26    | **5.2×** | 65.7          | 11.3    | **5.8×** |

| Worker 1600×850, ms/paso | Antes | Después | Mejora   |
|--------------------------|-------|---------|----------|
| Moore r2                 | 605   | 26.8    | **23×**  |
| Moore r3                 | 902   | 18.9    | **48×**  |
| Moore r5                 | 1645  | 21.5    | **77×**  |
| Von Neumann r1           | 65.1  | 18.8    | **3.5×** |
| Von Neumann r2           | 315   | 44.1    | **7.1×** |

> El paso del worker incluye armar el resultado (valores cambiados, población, copia del
> buffer), por eso no baja tanto como el core.

### 2026-12 (V) — Triangle: paso por columna, sin tope de cambios

Con el render ya en WebGL2, el overlay (pantalla completa, 1495×713 → 2990×713
triángulos, 10x) mostró **step 33.4 ms, render 8.1 ms, 22 fps**. El paso corre en el hilo
principal: `useWorker` nunca se activa (`TriangleWorkerManager` no se usa, como pasaba
con el worker de Hex).

**Causas** (perfil en Node, 2990×713): núcleo del paso 26–34 ms — recorrido por filas
sobre un grid por columnas (cada triángulo salta de columna) con tres `%` por celda —,
`_syncChangedToAutomaton` ~4 ms (un `Uint8Array` del grid rectangular por paso) y
actividad ~4 ms. Además, `CHANGED_CAP = 100 000` truncaba las celdas cambiadas: con más
cambios, la sincronización con `automaton.grid` (stats) quedaba desactualizada y la
actividad solo veía las primeras filas.

**Cambio** (`triangle-engine.js`):

- `_applyRule(src, dst, table)`: recorrido por columna con columnas vecinas resueltas una
  vez por `q`, columna de ceros para bordes sin wrap, sin `%`. La misma función aplica la
  regla twin del destroboscopio (antes, un segundo bucle casi idéntico).
- Celdas cambiadas en un `Uint32Array` sin tope (vista `subarray`); el renderer ya pausa
  la actividad sobre el 20%.
- Sync al grid rectangular sin asignar memoria: cada celda (x, y) cubre los triángulos
  (2x, y) y (2x+1, y) y la mayoría de 2 es "ambos vivos". Con > 25% de cambios, recorrido
  completo por columna. Con destroboscopio siempre completo: la lista solo tenía los
  cambios del paso twin y el rectangular quedaba desactualizado.
- `_describeTriangleStep` con `markDirtyFromCells: false`: ambos renderers de Triangle
  repintan todo, el `markDirty` por celda cambiada (hasta 1.2M por paso) era descartado.

**Paridad:** 3600 chequeos (10 reglas × wrap/bounded × destroboscopio × 3 grids, 30
pasos): grid triangular, celdas cambiadas, actividad, generación y retorno idénticos al
anterior; el rectangular idéntico salvo con destroboscopio, donde ahora es consistente.
A 2990×713 la simulación es idéntica y el rectangular, 100% consistente (el anterior
dejaba 164k–506k celdas desactualizadas en 8 pasos). Poblaciones del benchmark idénticas.

| Node, 2990×713, ms/paso   | Antes | Después | Mejora   |
|---------------------------|-------|---------|----------|
| Regla 50                  | 36.0  | 13.4    | **2.7×** |
| Regla 110 (1.2M cambios)  | 46.2  | 16.4    | **2.8×** |
| Regla 50 + destroboscopio | 71.7  | 25.4    | **2.8×** |

**En la app** (overlay, pantalla completa 1495×713 → 2990×713, 10x):

| Triangle | Antes   | Después     |
|----------|---------|-------------|
| step     | 33.4 ms | **6.1 ms**  |
| render   | 8.1 ms  | 4.2 ms      |
| frame    | 47.6 ms | **16.7 ms** |
| fps      | 22      | **60**      |

#### Fix — Triangle con zoom alto: canvas WebGL solo del área visible

El canvas WebGL cubría todo el grid: a zoom 11 con pantalla completa, ~16 000×6 800 px.
WebGL acota el drawing buffer (~33M px; 11138×4773 pedía 53M y obtenía 7546×4396) y el
renderer fijaba el `viewport` al tamaño del canvas, no al del buffer real: los triángulos
salían estirados (~1.6× en la captura), escalonados y corridos respecto de la grilla (un
canvas 2D, sin ese tope). Con el grid de pantalla completa (2990×713 triángulos) el tope
se cruza entre 6x y 7x: desde ahí la imagen ya no coincidía con la geometría y el zoom con
la rueda parecía perder el punto bajo el puntero (el ancla, medida sobre `#canvas`, era
correcta).

**Cambio:** el canvas WebGL y la grilla overlay cubren solo la región de `#canvas` visible
en su contenedor con scroll (re-encuadre en `scroll` y con `ResizeObserver`); el shader
resta el desplazamiento y `_fillInstances` recorre solo las columnas y filas visibles.
`viewport` = `drawingBufferWidth/Height`. Contexto con `antialias: true` (MSAA): bordes
suaves como con Canvas 2D.

**Verificado** (Chrome headless): el canvas WebGL mide el área visible (~1018×515) a
cualquier zoom, con drawing buffer igual; a zoom 11 con scroll, 10 191 triángulos con color
idéntico al grid y misma celda bajo el mouse; contra `TriangleRenderer`, centroides
idénticos y menos píxeles de borde distintos (MSAA).

#### Triangle — fallback Canvas 2D solo del área visible

`TriangleRenderer` (sin WebGL2) dibujaba sobre `#canvas` a tamaño completo: con zoom alto
el canvas 2D supera el tope del navegador (~268M px) y queda en blanco. La lógica del área
visible pasa a un módulo compartido, `rendering/visible-viewport.js` (`VisibleViewport` +
`strokeTriangleGrid`), que usan ambos renderers: `#canvas` queda con bitmap 1×1 y tamaño
por CSS (layout, scroll y mouse) y cada renderer dibuja en capas del tamaño de lo visible.
`TriangleRenderer` recorre solo las celdas visibles, cachea la grilla al tamaño visible y
pierde su dirty tracking con `Set` (siempre repinta completo). **Verificado** en la app con
WebGL deshabilitado: capa de ~1018×515 a cualquier zoom, 10 191 triángulos con color
correcto y mismo mouse a zoom 11 con scroll; al volver a modo estándar `#canvas` recupera
su tamaño.

#### Triangle — instancias sin ramas

Con un patrón denso a pantalla completa (2.1M triángulos visibles), `_fillInstances`
medía 6–13 ms: un `if` por celda con estado aleatorio falla la predicción la mitad de las
veces. **Cambio:** las vivas se escriben sin ramas (se escribe siempre y el índice avanza
solo si la celda está viva) y born/dying se agregan desde las listas de cooldown, después
de las vivas: en un mismo draw las instancias se rasterizan en orden y born pisa a la viva
del mismo triángulo. **Paridad:** color final por triángulo idéntico al anterior en 324
chequeos (con actividad, sin actividad, destroboscopio y ediciones que matan celdas en
cooldown).

| Node, 2990×713 todo visible | Antes        | Después    | Mejora    |
|-----------------------------|--------------|------------|-----------|
| Regla 50 con actividad      | 9.8–10.3 ms  | 4.5–5.3 ms | **~2×**   |
| Regla 110 con actividad     | 10.5–13.1 ms | 3.4–3.5 ms | **~3.4×** |
| Sin actividad               | 6.5–7.1 ms   | 3.1–3.4 ms | **~2.1×** |

#### Hex — solo el área visible

El canvas de Hex también crecía con el zoom: con el grid de pantalla completa (587×337
hexágonos) medía 8 Mpx a zoom 4 y **206 Mpx a zoom 20** (~820 MB de bitmap, cerca del tope
de canvas 2D), y el path vectorial dibujaba todos los hexágonos y blitteaba una grilla
del tamaño completo aunque se viera una fracción. **Cambio:** `HexRenderer` usa
`VisibleViewport` como Triangle — capa del tamaño visible, `#canvas` con bitmap 1×1. El
path vectorial dibuja solo los hexágonos visibles; el path pixel conserva el mapa
píxel→celda del contenido completo (se arma al cambiar zoom o grid, no con el scroll) y
copia por frame la ventana visible; la grilla punteada se traza solo con las líneas que
cruzan la región, completas desde y=0 para conservar la fase de los trazos.

**Paridad** contra el renderer anterior, recorte de la región visible: sin grilla, 0
píxeles distintos en ambos paths con scroll; con grilla, ≤60 de ~120k píxeles con
diferencia ≤5 por canal (antialiasing de los extremos de los trazos, que se calcula bajo
una traslación). Mouse: misma celda en todos los hexágonos visibles. En la app con scroll,
color correcto en todos los hexágonos visibles a cualquier zoom.

| Hex, pantalla completa (Chrome headless, tiempo real) | Antes  | Después    |
|-------------------------------------------------------|--------|------------|
| zoom 3 (pixel)                                        | 13 ms  | **1.6 ms** |
| zoom 4 (vector)                                       | 135 ms | **4.3 ms** |
| zoom 11                                               | 115 ms | **0.4 ms** |
| zoom 20                                               | 497 ms | **0.2 ms** |

#### Triangle — path pixel con triángulos chicos

A zoom 1 a pantalla completa hay más triángulos (2.1M) que píxeles (~0.9M) y el render
por instancias armaba y subía 4–6 MB por frame: con un patrón denso, render 7.2 ms (overlay,
step 14.6 ms, 41 fps). **Cambio:** con lado ≤ `RENDER.TRIANGLE_PIXEL_PATH_MAX_SIZE` (2) el
estado de las columnas visibles va a una textura `R8UI` (un código por triángulo: copia de
memoria por columna y born/dying desde las listas de cooldown) y un único triángulo que
cubre el viewport resuelve en el fragment shader el triángulo de cada píxel — centroide
más cercano de su fila, la misma regla que `TriangleGridManager.fromCartesian`. Sin
antialiasing (bordes nítidos, como el path pixel de Hex); si la textura excede
`MAX_TEXTURE_SIZE` se usan instancias.

**Verificado** (Chrome headless, WebGL por software): color de cada píxel idéntico al
esperado por `fromCartesian` en zoom 1 y 2, con scroll, actividad, destroboscopio y sin
actividad (0 píxeles distintos en ~650k); en la app, path pixel a zoom 1 y cambio de modo
correcto.

| Triangle, zoom 1, pantalla completa, 10x, patrón denso (overlay) | Antes   | Después     |
|------------------------------------------------------------------|---------|-------------|
| render                                                           | 7.2 ms  | **4.6 ms**  |
| frame                                                            | 24.6 ms | **20.2 ms** |
| fps                                                              | 41      | **50**      |

Menos de lo estimado (~1–2 ms): queda la copia y subida de ~2 MB de estado por frame. El
frame lo domina ahora el paso (~13 ms, simulación de 2.1M triángulos).

#### Triangle — worker eliminado

`TriangleEngine` tenía soporte de worker (`TriangleWorkerManager`, `triangle-worker.js`,
`_onWorkerResult`) detrás de `useWorker`, que nunca se activaba: Triangle siempre corrió
en el hilo principal. Con el paso a ~6 ms a pantalla completa, activarlo sumaría por
resultado la copia del grid completo a columnas, un resync y un recuento de población,
sin ganancia esperable — el mismo caso que el worker de Hex. Eliminados ambos archivos,
el código del worker en el motor, `WORKER.TRIANGLE_THRESHOLD` y el `step()` asíncrono.

### 2026-12 (VI) — Triangle: paso en WebAssembly SIMD

Con el render en el path pixel (4.6 ms), el frame a pantalla completa lo dominaba el paso
(~13 ms en el overlay, 50 fps). Perfil en Node (2990×713, A al 35%, evolución real):
`_applyRule` era el 85% del paso — 6.7 ms con la regla 50 (8% de celdas cambiadas por
paso) y 11.9 ms con la 110 (58%); el resto, la sincronización con `automaton.grid`.

**Cambio:** `triangle-step.wat` (host: `TriangleStepWasm`, binario embebido en base64)
procesa 16 triángulos por iteración: el vecino vertical se elige con `v128.bitselect` y
una máscara de paridad por columna, la regla con `i8x16.swizzle` sobre la tabla de 8
entradas, y las celdas cambiadas salen de `i8x16.bitmask` + `ctz` (costo proporcional a
los cambios), en el mismo orden que el JS. Columnas con stride múltiplo de 16 y ≥ h+2: el
paso escribe en src el padding vertical (fila −1 y fila h, con wrap o 0) antes de cada
columna, así el borde no necesita ramas; los bytes sobrantes se descartan con una máscara.

Para no copiar, **los grids viven en la memoria WASM**: `gridManager.grid`, `_newGrid` y
`_twinGrid` son arrays de vistas `Uint8Array` sobre ella, y `_changedBuf` una vista
`Uint32Array`. El resto del código (renderer, edición, sync) los usa igual. Una
`WebAssembly.Memory` por tamaño (sin `grow`): al redimensionar, las vistas del grid anterior
siguen válidas mientras se copian. `TriangleGridManager.shift()` ahora escribe sobre las
columnas existentes en lugar de reemplazarlas. Sin WASM SIMD (`WebAssembly.validate`
falso) o si un grid no está en la memoria WASM, el paso cae a `_applyRuleJs` (el de antes).

**Verificado:** paridad exacta del kernel con el JS (grid y lista de cambios, en orden) en 7
reglas × 6 tamaños (h múltiplo de 16 y no, 2×1, w impar) con y sin wrap; paridad del motor
completo WASM vs. JS en 5376 pasos con destroboscopio, `shift`, `setCell`, resize y
reactivación (grid, cambios, `automaton.grid`, generación). En la app (Chrome headless):
paso por WASM, paridad tras correr, desplazar y reactivar, consola sin errores.

| Triangle, 2990×713, evolución real (corridas intercaladas, 3 rep.) | JS           | WASM        |
|--------------------------------------------------------------------|--------------|-------------|
| `_applyRule`, regla 50 (Node)                                      | 7.1–7.3 ms   | **1.35 ms** |
| `_applyRule`, regla 110 (Node)                                     | 12.3–12.7 ms | **1.97 ms** |
| `step()` completo, regla 50 (Node)                                 | 6.9 ms       | **1.6 ms**  |
| `step()` completo, regla 110 (Node)                                | 10.8–11.1 ms | **3.0 ms**  |
| `_applyRule`, regla 110 (Chrome, 3064×689)                         | 11.2 ms      | **2.1 ms**  |

| Triangle, zoom 1, pantalla completa, 10x, patrón denso (overlay) | Antes   | Después    |
|------------------------------------------------------------------|---------|------------|
| step                                                             | 13.2 ms | **6.3 ms** |
| render                                                           | 4.6 ms  | 3.5 ms     |
| step + render                                                    | 17.8 ms | **9.8 ms** |
| fps                                                              | 50      | **61**     |

El frame queda limitado por el refresco (16.6 ms, jitter ±0.6 ms): 61 gen/s con N/frame 1.
En el navegador el step del overlay incluye más que el `step()` medido en Node (actividad
y stats del lote).

Memoria: los tres grids van siempre reservados (el twin antes se creaba al activar el
destroboscopio): ~2 MB más a pantalla completa.

### 2026-12 (VII) — Triangle: sync con `automaton.grid` y población una vez por lote

Perfil en la app (Chrome headless, 3062×795 tras el reajuste de geometría, 10x, regla
110): por frame, `_applyRule` 2.2 ms, sync con `automaton.grid` **3.9–4.2 ms por paso** y
`updateStats` **3.4 ms**. En el navegador la sync cuesta ~4× lo medido en Node: el
recorrido completo compara y llama a `renderer.markDirty` por celda cambiada, y los
renderers de Triangle lo ignoran. `updateStats` contaba con ramas `grid[][]` (1.2M
celdas rectangulares): Triangle informaba `population: null`.

**Cambio:** `TriangleEngine.syncBatch()` cierra el lote (`SpecialEngineManager.finishBatch()`,
tras el último paso del frame o del paso suelto). En una pasada por columna escribe
`automaton.grid` (AND de cada par de triángulos, sin comparar ni `markDirty`) y suma la
población de triángulos. Durante el lote nadie lee `automaton.grid`: el límite por
población y las stats usan el grid triangular. El costo del cierre entra en la
estimación fija por frame que descuenta el presupuesto del lote (`_specialRenderMs`), y
en el overlay cuenta como step. `TriangleGridManager.countPopulation()` suma sin ramas.

**Fix incluido:** mientras corría, la población de Triangle era la del grid rectangular
aproximado (celda viva si lo están sus 2 triángulos), y al dibujar la de triángulos: la
cifra saltaba al dar play y el límite por población usaba la aproximada. Ahora es siempre
la de triángulos, y la densidad se calcula sobre los triángulos (`getActiveCellCount()`).

**Verificado (Chrome headless):** `automaton.grid` igual al AND de cada par tras correr,
con paso suelto y con destroboscopio. La población mostrada es igual a
`countPopulation()`, el límite por población corta y no hay errores al salir del modo.

| Triangle, 3062×795, 10x, A al 35% (2 rep. intercaladas, headless) | Antes           | Después          |
|-------------------------------------------------------------------|-----------------|------------------|
| sync, regla 110                                                   | 3.9–4.2 ms/paso | **1.35 ms/lote** |
| `updateStats`, regla 110                                          | 3.4–3.5 ms      | **0.05 ms**      |
| gen/s, regla 110                                                  | 60              | **225–229**      |
| frame, regla 50                                                   | 9.8–10.4 ms     | **8.3–8.4 ms**   |
| gen/s, regla 50                                                   | 60              | 60               |

| Triangle, 2990×713, zoom 1, 10x (overlay, Chrome 159) | Antes | Después             |
|-------------------------------------------------------|-------|---------------------|
| gen/s, regla 110                                      | 61    | **260** (N/frame 5) |
| gen/s, regla 50                                       | 61    | **112** (N/frame 2) |
| fps                                                   | 61    | 61                  |

En el overlay el frame queda en el tope del refresco (16.8 ms) con ambas reglas. En la
regla 50 el paso lo domina `updateActivityAges` (3.6 ms headless, ~8% de cambios por paso,
bajo el umbral del 20% que lo pausa): la 110 lo saltea porque cambia más del 20%.

### 2026-12 (VIII) — Triangle: efecto de actividad por lote, un byte por celda

Perfil headless (3062×795, regla 50, ~190K cambios por paso): `updateActivityAges` 3.6 ms
por paso, el doble que `_applyRule`. Se repartía en registrar los cambios (~2.5 ms: cada
cambio tocaba 4 arrays de 2.4M — `ages`, `dAges`, `inCooling`, `inDying` — y el grid) y en
avanzar y compactar las dos listas (~1.1 ms), en cada paso.

**Cambio (`TriangleWebGL2Renderer`):**

- **Avance una vez por lote:** `updateActivityAges` solo registra. `advanceActivity()`
  avanza y compacta desde `SpecialEngineManager.finishBatch()`. El cooldown pasa a
  contarse en frames, como documenta `ACTIVITY_COOLDOWN`. Antes, con N pasos por frame,
  una celda nacida al principio del lote casi no llegaba a verse. Con N = 1 no cambia nada.
- **Un byte por celda y una lista:** `_activity` guarda los frames desde el último cambio
  (bits 0-6) y si fue un nacimiento (bit 7). Una celda está en `_activityList` si y solo si
  su edad es < cooldown: no hay entradas obsoletas ni flags de pertenencia. Registrar toca
  un array y lee el grid con la columna cacheada (los cambios vienen ordenados por
  columna). Born/dying se sigue comprobando contra el estado al pintar: una celda editada
  en pausa pierde el color igual que antes.
- `TriangleRenderer` (fallback Canvas 2D) separa registro y avance con sus `Set`.

**Verificado (headless):** born/dying igual a un modelo independiente (mapa celda → frame
del último cambio, con la pausa del 20%) en cada frame, con pasos sueltos y lotes de 3–4
pasos (~119K celdas born por frame), sin duplicados en la lista. Códigos del path pixel
correctos antes y después de editar en pausa. La regla 110 vacía la lista.

| Triangle, 3062×795, 10x, regla 50 (2 rep. intercaladas, headless) | Antes        | Después                         |
|-------------------------------------------------------------------|--------------|---------------------------------|
| actividad                                                         | 3.67 ms/paso | **1.19 ms/paso + 0.49 ms/lote** |
| N/frame                                                           | 1            | **2**                           |
| gen/s                                                             | 60           | **119–120**                     |

| Triangle, 2990×713, zoom 1, 10x, regla 50 (overlay, Chrome 159) | Antes  | Después |
|-----------------------------------------------------------------|--------|---------|
| gen/s                                                           | 112    | **178** |
| N/frame                                                         | 2      | **3**   |
| render                                                          | 1.6 ms | 2.2 ms  |
| fps                                                             | 61     | 61      |

El render sube porque la lista de actividad junta los cambios de 3 pasos. El frame sigue
en el tope del refresco (16.6 ms, jitter ±0.2 ms).

Prototipo sin leer el grid al registrar (estado deducido al pintar): 0.46 ms/paso, pero
una celda editada en pausa cambiaba de color. Se descartó por eso.

### 2026-12 (IX) — Triangle: bit de nacimiento en la lista de cambios del kernel

Con la actividad en un byte por celda, registrar un cambio seguía leyendo el grid para
saber si la celda nació: 1.19 ms/paso con la regla 50 (~190K cambios), contra 0.46 ms del
prototipo sin esa lectura.

**Cambio:** el kernel WASM (`triangle-step.wat`) marca en el **bit 31** del índice
empaquetado si la celda nació. El bit está libre: q < 4000 (`MAX_CELLS` × 2). Por bloque
de 16 hace un `i8x16.bitmask` más (los carriles con estado nuevo 1), y por celda cambiada
desplaza el bit de su carril. `_applyRuleJs` emite el mismo bit (`next << 31`). Los
renderers leen q como `(p >>> 16) & 0x7FFF`, y `TriangleWebGL2Renderer` registra sin leer
el grid: `act[idx] = (p >>> 24) & ACT_BORN`.

**El bit solo se pide cuando sirve.** Con muchos cambios el efecto de actividad se pausa
(`AppConfig.RENDER.ACTIVITY_MAX_CHANGE_FRACTION`, el 20% que antes era un literal en tres
renderers), y el bit costaba ~9% del paso con la regla 110 (58% de cambios). El parámetro
`withBorn` del kernel elige, una vez por bloque y igual en todo el paso, entre el bucle con
bit y el de siempre. `TriangleEngine` lo predice con el paso anterior (`_wantBornBit`).
Si la predicción falla, el paso cae bajo el 20% sin bit y el renderer registra leyendo el
grid (`hasBornBit = false`). Ambos bucles usan la base del bloque precalculada
(`(q << 16) | r`), una operación menos por cambio que antes.

**Verificado:** paridad exacta WASM ↔ JS en 196 combinaciones (7 tamaños × 7 reglas × wrap
× `withBorn`): grid, lista en el mismo orden y bit (17.6M cambios, bit igual al estado
nuevo). El binario de HEAD se reprodujo byte a byte con `wabt` antes de compilar el nuevo.
En la app (headless): born/dying igual al modelo independiente con lotes de 3–4 pasos,
transición con predicción fallida (`41.6%:grid … 18.8%:grid 16.7%:bit`), edición en pausa,
destroboscopio, límite por población y sync de `automaton.grid`.

| Triangle, 3062×795, 10x (2 rep. intercaladas, headless) | Antes             | Después               |
|---------------------------------------------------------|-------------------|-----------------------|
| registro de actividad, regla 50                         | 1.19–1.22 ms/paso | **0.43–0.45 ms/paso** |
| gen/s, regla 50 (N/frame)                               | 112–118 (~1.9)    | **166–177 (~2.9)**    |
| `_applyRule`, regla 110                                 | 2.30–2.37 ms      | **2.21 ms**           |
| gen/s, regla 110 (N/frame)                              | 196–211 (~3.4)    | **228–231 (~3.8)**    |

| Triangle, 2990×713, zoom 1, 10x (overlay, Chrome 159) | Antes   | Después     |
|-------------------------------------------------------|---------|-------------|
| gen/s, regla 50 (N/frame)                             | 178 (3) | **238 (4)** |
| gen/s, regla 110 (N/frame)                            | 260 (5) | **293 (5)** |
| render, regla 50                                      | 2.2 ms  | 2.0 ms      |
| fps                                                   | 61      | 60–61       |

### 2026-12 (X) — Triangle: born/dying del path pixel sin ramas

El pendiente era la copia y subida del estado al render, pero el desglose de
`_renderPixel` (regla 50, 3062×795, zoom 1, headless con GPU real: ANGLE/D3D11, RTX 2060)
mostró otro cuello:

| `_renderPixel`, regla 50 (~209K celdas en la lista de actividad) | ms/frame |
|------------------------------------------------------------------|----------|
| 1. copia de las columnas visibles a `_codes`                     | 0.07     |
| 2. born/dying desde la lista de actividad                        | **1.15** |
| 3. subida a la textura `R8UI` (CPU; con `gl.finish` 0.74)        | 0.93     |

El paso 2 tenía dos ramas por celda: nacida o muriendo es ~50/50 y el predictor fallaba,
más el chequeo de rango de columnas visibles (dos comparaciones).

**Cambio** (`triangle-webgl2-renderer.js`): una tabla de 8 entradas (`ACTIVITY_CODE`)
indexada por `(nació << 2) | estado` da el código sin ramas; las ediciones siguen
cubiertas (muerta que "nació" → DEAD, viva que "murió" → ALIVE). Con todas las columnas
visibles (zoom 1, lo habitual en este path) el bucle no chequea rango; si no, una sola
comparación sin signo (`(idx - lo) >>> 0 >= span`).

En un micro-benchmark del bucle (710K celdas): 2.9–3.5 ms → 1.5–2.0 ms solo con la tabla
→ **0.74–0.95 ms** además sin chequeo de rango.

**Paridad:** códigos idénticos al bucle anterior en zoom 1 (todas las columnas) y zoom 2
(tramo de columnas), con 2000 celdas editadas a mano y los 4 códigos presentes: 0
diferencias. Sync de `automaton.grid` sin diferencias en todas las corridas.

| Triangle, 3062×795, 10x (2 rep. intercaladas, headless) | Antes        | Después          |
|---------------------------------------------------------|--------------|------------------|
| render, regla 50                                        | 2.17–2.24 ms | **1.46–1.50 ms** |
| gen/s, regla 50                                         | 185–202      | **229–233**      |
| render, regla 110 (actividad pausada)                   | 0.93–0.98 ms | 0.96–0.97 ms     |
| gen/s, regla 110                                        | 235–239      | 236–239          |

| Triangle, 2990×713, zoom 1, 10x (overlay, Chrome 159) | Antes   | Después     |
|-------------------------------------------------------|---------|-------------|
| gen/s, regla 50 (N/frame)                             | 238 (4) | **291 (4)** |
| render, regla 50                                      | 2.0 ms  | **1.5 ms**  |
| gen/s, regla 110 (N/frame)                            | 293 (5) | 287 (4)     |
| render, regla 110                                     | —       | 1.0 ms      |
| fps                                                   | 60–61   | 61          |

La 110 queda en el ruido: con su actividad pausada el bucle nuevo no trabaja.

### 2026-12 (XI) — Modo estándar: salteo de bloques estables (Moore radio 1)

Idea tomada de las técnicas "sparse" de [cell-auto.com/optimisation](https://cell-auto.com/optimisation/):
calcular solo cerca de lo que cambia. La regla es local: si un bloque y sus 8 vecinos no
cambiaron, el bloque tampoco cambia.

**Solo con período 1 no servía.** En una sopa de Life (1600×850) en la generación 10 000
cambia el 0.87% de las celdas, pero la ceniza está llena de blinkers: seguían activos el
65% de los bloques de 8×8 y el 100% de los de 32×32. Con **período 2** (bloque y vecinos
iguales que *dos* generaciones atrás) los activos bajan a 0–10%: la próxima generación del
bloque es igual a la anterior, que ya está en el back buffer, así que ni se escribe.

**Cambio** (`core/stable-tiles.js`, `rule-engine.js`, `cellular-automaton.js`, copia en
`automaton-worker.js`): bloques de 8×8 (`AppConfig.STABLE_TILES`) con tres modos por paso:
*calcular* (algún bloque de la vecindad 3×3 cambió respecto de dos generaciones atrás),
*comparar* (oscila: los cambios para el renderer salen de comparar los dos buffers) y
*saltear*. El paso por bloques recorre columna por columna los tramos de filas activos:
misma lista de cambios en el mismo orden que el paso denso.

- **Historial:** los flags solo valen si los buffers guardan dos generaciones
  consecutivas de la regla actual. `begin()` detecta cambios de tamaño, de wrap y de
  buffers (resize, shift, deserialize); el core invalida en `setCell`, `clear`,
  `setNeighborhood`, `deserialize` e `invalidatePopulation()` (que `updateStats()` llama tras
  toda edición masiva), y `RuleEngine` al cambiar de regla. Tras invalidar: un paso denso
  rehace el historial y el siguiente es un sondeo con flags.
- **Respaldo denso:** con todo activo el paso por bloques cuesta 10–20% más (compara cada
  celda con el back buffer). Con ≥ 85% de bloques a calcular se usa el paso denso de
  siempre y se sondea cada 16 pasos.
- **Worker:** además del paso, la población pasa a incremental (antes, recuento completo
  por lote) y los lotes de varios pasos acumulan cambios con marca + lista persistentes
  (antes, un mapa del tamaño del grid nuevo por lote y recorrido entero). Con el paso en
  ~1 ms esas pasadas completas dominaban.

**Paridad:** core contra HEAD paso a paso — 4 tamaños (no múltiplos de 8) × 6 reglas (con
B0) × 4 modos de wrap, con `setCell`, escrituras masivas + `invalidatePopulation()`, cambio
de wrap, de regla, de vecindad ida y vuelta y shift: **86 400 pasos, 0 diferencias** (74% por
bloques). Worker contra HEAD: 7 920 lotes de 1–8 pasos (23 760 pasos) con `sync` y `config`:
0 diferencias. Mutaciones de control (sin invalidar en el core / en el `sync` del worker):
34 953 y 2 254 diferencias, el test las detecta.

| Node, Life desde sopa 35%, ms/paso (wrap) | Gen 0       | Gen 1000    | Gen 3000    | Gen 6000    |
|-------------------------------------------|-------------|-------------|-------------|-------------|
| 500×500                                   | 3.27 → 3.51 | 3.01 → 1.01 | 3.04 → 0.38 | 3.03 → 0.18 |
| 1600×850                                  | 17.4 → 17.2 | 17.1 → 3.76 | 16.9 → 1.66 | 16.4 → 1.09 |
| 1600×850, Day & Night (no se asienta)     | 17.1 → 17.2 | 16.3 → 12.9 | 17.2 → 14.0 | 16.4 → 12.9 |

| App headless, 10x, 2 rep. intercaladas      | Antes        | Después           |
|---------------------------------------------|--------------|-------------------|
| Life asentada (gen 5000), 1600×850 (worker) | 97–98 gen/s  | **780–837 gen/s** |
| Life asentada (gen 5000), 560×560           | 334 gen/s    | **960 gen/s**     |
| step, 560×560                               | 2.81–2.94 ms | **0.16–0.18 ms**  |
| Sopa nueva, Life 1600×850 (todo activo)     | 57–65 gen/s  | 55–68 gen/s       |
| Sopa nueva, Day & Night 1600×850            | 60–73 gen/s  | 65–85 gen/s       |

La población mostrada coincide con el recuento del grid en todas las corridas.

### 2026-12 (XII) — Worker: Moore radio 1 empaquetado en bits

La otra técnica de [cell-auto.com/optimisation](https://cell-auto.com/optimisation/):
32 celdas por palabra y sumadores hechos con operaciones de bits. Se aplica solo en el
worker porque ahí el grid es interno: el render y la edición usan el grid de bytes del hilo
principal, que recibe índices cambiados y valores. En el hilo principal habría que
desempaquetar para el renderer en cada paso.

**Cambio** (`automaton-worker.js`, `stepMoore1Packed`): con Moore radio 1 el worker guarda el
grid como columnas de palabras `Int32Array` a lo largo de y (`init` y `sync` empaquetan).

1. Por columna, la suma vertical arriba + centro + abajo en 2 bits: es un sumador completo,
   con los desplazamientos de y entre palabras y el wrap vertical.
2. Por palabra, la suma de las columnas x−1, x y x+1 da el total de la caja 3×3 (0..9, en
   4 bits). `compilePackedRule` genera con `new Function` una expresión de bits para la regla:
   nace con total = b, sobrevive con total = s + 1. Así cualquier regla B/S cuesta lo mismo.
3. Los cambios salen de `next ^ cur` recorriendo solo los bits en 1. La lista y su orden son
   los mismos que en el paso por celda.

Reemplaza en el worker a los bloques estables (XI), que siguen en el hilo principal. El
empaquetado gana también en Life asentada (0.51 contra 1.19 ms por paso): con pocos
cambios, extraerlos de las palabras es casi gratis.

**Paridad:** worker nuevo contra el de antes de XI, con 4 tamaños (incluidos altos no
múltiplos de 32: 163, 97, 31), 6 reglas (con B0 y B1/S08), 4 modos de wrap, Moore r1 y r2, lotes
de 1 a 8 pasos, `sync` con ediciones y cambio de wrap. Resultado: **28 160 lotes (84 480
pasos), 0 diferencias** en celdas, valores, población, generación y orden de los cambios.
Como control se rompió el wrap vertical empaquetado: dio 10 276 diferencias.

| Node, paso Moore r1 (wrap)  | Worker por celda | Empaquetado |
|-----------------------------|------------------|-------------|
| Life, sopa 35%, 1600×850    | 13.6 ms          | **1.13 ms** |
| Day & Night, sopa, 1600×850 | 13.8 ms          | **1.13 ms** |
| Life, sopa, 2000×2000       | 23.0 ms          | **3.06 ms** |
| Life asentada, 1600×850     | 1.19 ms (XI)     | **0.51 ms** |

| App headless, 10x, 2 rep. intercaladas | Antes (XI)  | Después           |
|----------------------------------------|-------------|-------------------|
| Sopa nueva, Life 1600×850              | 48–64 gen/s | **777–791 gen/s** |
| Sopa nueva, Day & Night 1600×850       | 81–82 gen/s | **960 gen/s**     |
| Life asentada (gen 5000), 1600×850     | 788–853     | **937 gen/s**     |
| 560×560 (hilo principal, sin cambios)  | 729–738     | 719–758           |

En la app la ganancia es menor que en el paso: el resto del costo está en el hilo principal,
que aplica los cambios y renderiza. Con el paso en ~1 ms, el worker hace ~25 pasos por frame.

### 2026-12 (XIII) — Modo 3D: paso incremental con salteo del vacío y vecinos en el shader

El modo 3D (`automaton3d-engine.js`, `volume-webgl2-renderer.js`) nació de un prototipo
aislado; estas son las decisiones de rendimiento que se midieron ahí antes de integrarlo.

**Paso incremental** (idea de leddoo en TanTanDev/3d_celluar_automata): `neighbors[i]` guarda
los vecinos en estado 1 de cada celda entre generaciones. El paso recorre el volumen aplicando
la regla con esos conteos y después suma o resta 1 alrededor de las celdas que entraron o
salieron del estado 1. Contar 26 vecinos por celda y generación era el costo dominante; así
queda un recorrido O(celdas) barato más O(cambios · vecindad).

**Salteo del vacío**: sin B0, cuatro celdas muertas y sin vecinos vivos no cambian. El
recorrido lee `state` y `neighbors` de a una palabra de 32 bits y saltea las que dan 0 en
ambas. La cola (n no múltiplo de 4) se recorre sin salteo.

**Paridad:** contra un paso de referencia con recuento completo, 19 reglas × 3 tamaños
(16³, 13×10×7 y 20×12×9: lados no múltiplos de 4) × 25 generaciones, más un cambio de regla en
caliente de Moore a von Neumann con menos estados. Resultado: **0 diferencias**.

| Node, ms por generación (sin → con salteo) | 445       | Amoeba 1  | Clouds 1 (denso) | Builder 1 | Large Lines |
|--------------------------------------------|-----------|-----------|------------------|-----------|-------------|
| 128³                                       | 4.98→1.32 | 4.60→1.07 | 5.25→4.27        | 4.70→1.18 | 5.38→1.48   |
| 192³                                       | 16.4→3.7  | 15.3→3.3  | 18.2→14.1        | 14.6→3.3  | 15.0→3.6    |

Las reglas que llenan el volumen (Clouds) ganan poco: casi no hay palabras vacías.

**Vecinos contados en el shader**: la oclusión y el color por vecinos necesitan los vecinos
vivos de la celda impactada. La versión A subía `neighbors` como segunda textura 3D; la B los
cuenta en el shader con 26 `texelFetch` solo en el punto de impacto (uno por píxel). Medido
en headless (RTX 2060, velocidad máxima, A y B intercaladas, 2 repeticiones):

| Headless, por frame | A: dos texturas  | B: vecinos en shader |
|---------------------|------------------|----------------------|
| Subida, 256³        | 7.0–7.8 ms       | **3.7–4.0 ms**       |
| Subida, 192³        | 1.2–1.4 ms       | **0.66–0.70 ms**     |
| GPU                 | dentro del ruido | dentro del ruido     |
| Amoeba 1, 256³      | 48 gen/s         | **52–56 gen/s**      |

En el navegador del usuario (Opera, regla 445, 1868×914): 192³ con paso 7.4 ms, subida
0.48 ms y GPU 2.8 ms a 60 fps; 128³ con paso 2.4 ms y GPU 3.4 ms. Integrado en la app
(headless, 128³, 445, velocidad 10): 254–262 gen/s a 61 fps, subida 0.16 ms, GPU 2.4–3.4 ms.

El efecto de actividad del modo no agrega subidas: el renderer alterna dos texturas de estado
y sube cada generación a la más vieja, así la otra conserva la generación anterior para
comparar en el shader.

### 2026-12 (XIV) — Lenia: convolución por FFT real

Lenia (`lenia-engine.js`) calcula en cada paso el potencial U = K ∗ A con un núcleo radial de
radio R: de 9 vecinos (patrones de Life, R=2) a ~4000 (R=36). Nació de un prototipo aislado
(`tests/lenia`), donde se midió esto antes de integrarlo.

**FFT real** (`fft-convolution.js`): la convolución toroidal se hace en el espectro, con costo
O(n² log n) independiente de R. Frente a una FFT 2D compleja radix-2 (filas en el lugar,
columnas copiadas una por una):

- Filas: dos filas reales por FFT compleja (z = a + i·b) y separación por simetría hermítica;
  se guardan n/2+1 columnas del espectro.
- Columnas: la FFT a lo largo de y se aplica a filas enteras a la vez (mariposas entre filas,
  bucle interno contiguo), sin copiar columnas. En el perfil de la compleja a 512² las
  columnas eran 10,2 ms, de los cuales 4,7 ms eran la copia con stride.
- Inversa: igual, reconstruyendo las filas de a pares.

**Paridad:** Orbium tras 300 pasos difiere 4e-12 de la versión compleja; en una sopa caótica
la diferencia arranca en 1,9e-15 y crece por la sensibilidad del sistema, con masas iguales
hasta 5,6e-6 relativo. El motor integrado (column-major, i = x·n + y, la FFT es simétrica en
los ejes) contra el prototipo: Orbium 5e-12 tras 300 pasos; 50 de 51 especies idénticas tras
200 pasos y la restante (una SmoothLife caótica) 1,5e-3 con la misma masa. Los patrones de
Life dan diferencia 0 tras su período.

| Node, ms por paso | Compleja | **Real** |
|-------------------|----------|----------|
| 128²              | 1.44     | **0.63** |
| 256²              | 6.86     | **2.59** |
| 512²              | 34.7     | **10.8** |
| 1024²             | 156      | **48.5** |

En el navegador del usuario (Chrome, 1868×914, prototipo): O2u 128² 0,50 ms/paso, 3R6r 256²
2,22 ms y ~4T2v 512² 12,48 ms, los tres a 60 fps. Integrado en la app (headless, velocidad
10, dos corridas): paso 0,56–0,58 / 2,38–2,43 / 13,2–14,4 ms y 908–953 / 237–242 / 66–67
gen/s. A 128² el techo es el nivel de velocidad (16 pasos por frame); desde 256² manda el
presupuesto de `MAIN_THREAD_FRAME_MS`. En el navegador del usuario, integrado (Opera / Chrome
159, velocidad 10): O2u 128² 960 gen/s (16 por frame, 0,53 ms/paso) a 60 fps; 3R6r 256² 244
gen/s (4 por frame, 2,4 ms/paso) a 61 fps; ~4T2v 512² 57 gen/s a 57 fps (un paso de 13 ms ya
supera el presupuesto). Render 0,5 / 0,9 / 1,3 ms.

**Render:** el estado float64 se cuantiza a 0..255 solo cuando el renderer pide las columnas
(una vez por frame, no por paso) en un `Uint8Array` cuyas columnas son vistas `subarray`, y
se pinta con la paleta de 256 tonos por el path de paleta en WASM: 0,56–0,97 ms por frame
(128² a zoom 4 hasta 512² a zoom 1).

### 2026-12 (XV) — Lenia: FFT radix-4 sin reordenar, pincel y vista previa

**FFT** (`fft-convolution.js`): dos cambios sobre la real de (XIV).

- Radix-4 (con una etapa radix-2 si el tamaño no es potencia de 4): menos
  multiplicaciones y la mitad de recorridos sobre la memoria.
- Sin reordenar por bits invertidos: la directa (decimación en frecuencia) entrega el
  espectro en ese orden y la inversa (decimación en tiempo) lo toma así. El núcleo queda en
  el mismo orden, y ya lleva la escala de la inversa.

**Paridad:** convolución con diferencia relativa ≤ 6,3e-16; contra la directa, ≤ 3,1e-15.
Las 51 especies tras 100 pasos: mediana 2,6e-14 y peor caso 9,7e-10 (una caótica, con la
misma masa hasta 3e-11). Orbium tras 300 pasos, 3,2e-12. Bordes cerrados contra la
referencia celda a celda, ≤ 1e-13.

| Node, ms por paso | Radix-2 | **Radix-4** |
|-------------------|---------|-------------|
| 128 × 128         | 0.45    | **0.26**    |
| 256 × 128         | 0.93    | **0.54**    |
| 256 × 256         | 1.96    | **1.10**    |
| 512 × 256         | 4.05    | **2.31**    |
| 512 × 512         | 8.39    | **4.94**    |
| 1024 × 512        | 17.8    | **9.62**    |

En la app (Chrome headless, velocidad 10, dos corridas intercaladas, gen/s): 256 × 128
585–595 → 950–958 (techo de 16 pasos por frame); 512 × 256 117–118 → 237–240; 1024 × 512
36–39 → 60. En el navegador del usuario (Opera / Chrome 159, velocidad 10), ya con radix-4:
512 × 256 244 gen/s (4 por frame, 2,4 ms/paso, render 1,5 ms) y 1024 × 512 61 gen/s (1 por
frame, 10,5 ms/paso, render 2,7 ms), los dos a 61 fps.

**Pincel:** la masa se actualiza por diferencia en lugar de sumar el mundo en cada punto del
trazo: a 1024 × 512, de 0,16–0,38 a 0,003–0,016 ms por punto.

**Vista previa de patrones** (`patterns.js`, todos los modos): el patrón se arma una vez en
un canvas de 1 px por celda y el puntero solo lo estampa. Con la especie más grande (7600
celdas), de 1,06 a 0,10 ms por movimiento (headless, con `getImageData` al final de cada
tanda); el alfa difiere en 1/255 como máximo. Con patrones chicos cuesta más, 0,09 ms
contra 0,005: irrelevante a un evento por frame.

### 2026-12 (XVI) — Lenia 3D: FFT real en tres ejes, en un worker

La convolución 3D (`fft-convolution-3d.js`) reusa la 2D de (XV): el cubo n³ son n² filas
reales de n, y la etapa entre filas se parte en una FFT sobre y (dentro de cada plano) y otra
sobre z (entre planos). Contra la convolución directa, diferencia relativa ≤ 2,5e-15.

- **Worker propio** (`lenia3d-worker.js`): un paso cuesta lo que un frame o más, así que no
  entra en el presupuesto del hilo principal. El worker hace los pasos que entren en
  `LENIA3D.RUN_BUDGET_MS`, cuantiza a 0..255 y transfiere los buffers; el hilo principal
  pide más apenas recibe y dibuja una vez por frame.
- **Mapa de ocupación por eje**: el máximo por bloque de 8³ (con una celda de margen) se
  reduce en x, después en y, después en z. Mismo resultado bit a bit que recorrer los
  bloques; con criaturas grandes la cuantización baja de ~3 a 1,3 ms a 64³.

En el navegador del usuario (Chrome 159, RTX 2060, 1868 × 914, Granome ventilans, vista de
superficie, velocidad máxima), medido con el prototipo:

| Mundo | gen/s | Paso (ms) | Cuantizar (ms) | Subida (ms) | GPU (ms) | fps |
|-------|-------|-----------|----------------|-------------|----------|-----|
| 64³   | 154   | 5.68      | 1.29           | 0.02        | 3.56     | 60  |
| 128³  | 15    | 53.28     | 9.39           | 0.20        | 7.77     | 60  |

Por eso 64³ es el valor por defecto. Integrado en la app, en Chrome headless con la misma
especie a 64³: 145 gen/s contra 148 del prototipo, con el mismo estado bit a bit tras 20
pasos (5 especies). En el navegador del usuario (Opera / Chrome 159, 1496 × 637, Diguttome
saliens, velocidad 10): 159 gen/s a 60 fps, GPU 1,1 ms. En el overlay, *step* es el cómputo del frame entero (unos 2
pasos más
la cuantización), no el de un paso.

### 2026-12 (XVII) — 3D piramidal: paso por tabla y salteo de filas vacías

Cada cubo guarda sus 6 pirámides en un byte (`pyramid3d-engine.js`). El estado siguiente de las
6 depende de 12 bits, las propias y las que las miran desde los cubos contiguos, así que el paso
es una lectura por cubo en una tabla de 4096 en lugar de contar 5 vecinas por pirámide.

**Salteo de filas vacías:** sin B0, una fila de cubos vacía cuyas 4 filas contiguas también lo
están sigue vacía. Una marca por fila (y, z) alcanza para no recorrerla.

**Paridad:** 9000 pasos con 300 reglas al azar, lados 5, 12 y 16, bordes toroidales y cerrados y
cambio de regla en caliente, con y sin salteo: 0 diferencias.

| Node, ms por generación (sin → con salteo) | B135/S02  | B123/S12345 | B235/S015 (bloque) |
|--------------------------------------------|-----------|-------------|--------------------|
| 64³                                        | 1.39→0.18 | 1.39→0.19   | 1.34→0.40          |
| 128³                                       | 11.3→1.16 | 11.2→1.19   | 10.7→2.93          |

Promedio de las primeras n generaciones (n = lado). Cuando el cristal llena el volumen el
salteo ya no aporta: 128³ vuelve a ~10 ms por paso (61 gen/s a 60 fps en headless, RTX 2060).
En el navegador del usuario (Opera / Chrome 159, 1496 × 637), en esa transición: paso 9,8 ms,
GPU 2,0 ms y 56 fps.

**Shader:** dentro de un cubo con alguna pirámide viva, el rayo se parte en los 6 planos
diagonales (7 tramos como mucho). Separar los shaders por tipo de celda (`volume-shaders.js`) dejó
la imagen de los cubos idéntica píxel a píxel en las 4 vistas comparadas.

### 2026-12 (XVIII) — 3D de dodecaedros rómbicos: el paso incremental sobre la red FCC

`rhombic3d-engine.js` extiende el motor cúbico (XIII): solo cambian los 12 desplazamientos y la
siembra. Las celdas son los puntos con x+y+z par de un volumen denso n³; los impares quedan
siempre muertos y el salteo de a 4 los descarta junto con el vacío. Cuesta el doble de memoria
que una red compacta, a cambio de no tocar el paso, la subida de la textura ni el renderer.

**Paridad:** contra la definición celda a celda, 40 reglas al azar (C = 2..5, bordes toroidales y
cerrados) × 12 generaciones: 0 diferencias.

| Regla 3,4/2/10 ("Espuma"), mundo poblado | paso     | gen/s | fps | GPU    |
|------------------------------------------|----------|-------|-----|--------|
| 64³, prototipo en el navegador           | 1,42 ms  | 472   | 60  | 3,3 ms |
| 128³, prototipo en el navegador          | 10,91 ms | 60    | 60  | 2,3 ms |

Opera / Chrome 159, RTX 2060, 1868 × 914. Integrado, en headless: 435 y 60 gen/s.

**Shader:** el rayo va de celda en celda saliendo por el más cercano de los 6 pares de planos.
Contra un trazado por CPU con pasos cortos, 2700 píxeles: 0 diferencias.

### 2026-12 (XIX) — 3D cúbico y rómbico: paso en WebAssembly SIMD

**Problema:** con el volumen poblado el salteo del vacío (XIII) rinde poco. Entre la mitad y tres
cuartos del paso se iban en aplicar la regla celda por celda, y el resto en sumar vecinos.

**Cambio:** `automaton3d-step.wat` (host: `Automaton3DStepWasm`, binario embebido en base64) hace
el mismo paso incremental:

- **Regla:** 16 celdas por instrucción. Nacimiento y supervivencia salen de tablas de 32 entradas
  (dos `i8x16.swizzle`), y las celdas que cambian, de la máscara de bits. Saltea de a 16 vacías.
- **Vecinos:** el cubo de 3×3×3 se suma como 9 filas de tres celdas, una suma de 32 bits por fila
  en lugar de una por vecino. Cada vecindad (26, 6 y 12) se define con tres constantes: la fila del centro, las
  de cara y las de arista. Las celdas de las caras vuelven a JS, que resuelve los bordes.

El estado vive en la memoria WASM y el renderer lo sube desde ahí. El paso en JS queda como
respaldo sin SIMD.

**Paridad:** contra el motor anterior, los 33 ejemplos más dos reglas extra (una con B0), en 32³,
64³, 96³, 128³ y 192³, con bordes toroidales y cerrados, y cambiando bordes, regla y siembra en
marcha: 0 diferencias en estado, conteos y población.

| `benchmark.html`, 200 pasos | 64³ antes | 64³ después | 128³ antes | 128³ después |
|-----------------------------|-----------|-------------|------------|--------------|
| Cubos 4/4/5/M               | 0,54 ms   | 0,11 ms     | 2,3 ms     | 0,7–0,8 ms   |
| Cubos Pyroclastic           | 2,00 ms   | 0,63 ms     | 13,1 ms    | 2,9–3,0 ms   |
| Rómbico 2,3/3/5             | 2,52 ms   | 0,55 ms     | 10,2 ms    | 2,3–2,4 ms   |
| Rómbico 3,4/2/10            | 1,62 ms   | 0,47 ms     | 12,4–12,7 ms | 2,6 ms     |

Chrome 159 headless. En Node, la mediana de los ejemplos mejora 7× a 64³ y 5–6× a 128³; donde
menos, en cristales con muchas nacidas por paso (/1,2/2: 2,4–3,2×).

### 2026-12 (XX) — Lenia 3D: FFT que saltea filas vacías

**Problema:** una criatura ocupa una parte del cubo, pero la FFT de (XVI) transformaba las n²
filas a la ida y a la vuelta, y el crecimiento y la cuantización recorrían las n³ celdas.

**Cambio:** `Lenia3DSimulation` marca qué filas en x pueden tener masa. `convolve()` acepta dos
marcas por fila, opcionales:

- **Ida:** las filas sin masa no se transforman, y la FFT sobre y saltea los planos vacíos.
- **Vuelta:** solo se calculan los planos y las filas a menos de R de alguna con masa, y el
  crecimiento se aplica solo ahí. La FFT sobre z va siempre entera.
- **Cuantización:** las filas vacías se llenan con 0, también en el mapa de ocupación.

Vale solo si el crecimiento con potencial 0 es negativo (si no, el vacío se llena); con otras
reglas se recorre todo, como antes.

**Paridad:** contra la versión anterior, 0 diferencias bit a bit en estado, masa, centro,
cuantización y ocupación: las 34 especies a 64³, 14 a 128³ y 20 a 32³, sumando otra
criatura en marcha sobre el borde, con sopas, las tres funciones de crecimiento, el mundo vacío y
reglas donde el salteo no vale.

| Una criatura (mediana, Node) | Paso | Cuantizar | Peor especie | Mejor especie |
|------------------------------|------|-----------|--------------|---------------|
| 64³, 34 especies             | 1,5× | 2,5×      | 6,1 → 6,5 ms (vagus, llena el mundo) | 6,7 → 2,4 ms |
| 128³, 14 especies            | 2,9× | 4,7×      | 54,6 → 31,7 ms | 65,8 → 17,0 ms |

| `benchmark.html`, Diguttome saliens | Antes            | Después          |
|-------------------------------------|------------------|------------------|
| 64³                                 | 6,6 ms, 151 gen/s | 2,7 ms, 371 gen/s |
| 128³                                | 63,5 ms, 16 gen/s | 19,5 ms, 51 gen/s |

Chrome 159 headless; incluye la cuantización y la ida y vuelta al worker.

### 2026-12 (XXI) — Lenia 2D: el mismo salteo, por columnas

`LeniaEngine` usa las marcas de (XX) con las columnas del grid, que son las filas de la FFT. La
FFT entre columnas va siempre entera; se ahorran las de cada columna, el crecimiento y la
cuantización. Cualquier edición marca todas las columnas y el paso siguiente las ajusta: así
ninguna herramienta (pincel, pan, estampado, bordes) tiene que saber cuáles tocó. En los ejes sin
wrap la franja de ceros de la FFT (≥ R) evita que un borde alcance al otro.

**Paridad:** 0 diferencias bit a bit en estado, masa y cuantización, con bordes toroidales y
cerrados, sopas, las tres funciones de crecimiento, reglas donde el salteo no vale y ediciones en
marcha (pan, pincel, goma, otra criatura, cambio de tamaño y de regla).

| Orbium, `benchmark.html`, 200 pasos | Antes            | Después          |
|-------------------------------------|------------------|------------------|
| 256 × 256                           | 1,56 ms          | 0,72 ms          |
| 512 × 512                           | 5,5–6,7 ms       | 2,2–2,6 ms       |
| 1024 × 1024                         | 23,5 ms, 42 gen/s | 9,6–9,8 ms, 102–104 gen/s |

Chrome 159 headless. En Node, mediana de las especies con una criatura: 2,0× a 256 × 128 (17
especies) y 2,2× a 512 × 256 (7). Con todas las columnas ocupadas no cambia (0,80 → 0,79 ms a
256 × 128; 3,41 → 3,41 ms a 512 × 256).

### 2026-12 — XIX a XXI en el navegador del usuario

`benchmark.html`, 200 pasos, render completo, semilla 1 (Opera / Chrome 159). Solo hay medición
de después; las poblaciones de los casos 3D y de Orbium son las mismas que en headless.

| Caso                      | Paso     | p95      | Render + GPU | gen/s |
|---------------------------|----------|----------|--------------|-------|
| Lenia Orbium, 512 × 512   | 2,12 ms  | 2,20 ms  | —            | 472   |
| Lenia 3D Diguttome, 128³  | 17,95 ms | 18,70 ms | 4,67 ms      | 56    |
| Cubos 4/4/5/M, 128³       | 0,87 ms  | 1,20 ms  | 2,93 ms      | 1100  |
| Cubos Pyroclastic, 128³   | 3,60 ms  | 4,20 ms  | 2,70 ms      | 278   |
| Pirámides B135/S02, 128³  | 4,31 ms  | 11,30 ms | 3,35 ms      | 232   |
| Pirámides B235/S015, 128³ | 2,78 ms  | 2,90 ms  | 3,39 ms      | 360   |
| Rómbico 2,3/3/5, 128³     | 2,69 ms  | 4,20 ms  | 2,07 ms      | 371   |
| Rómbico 3,4/2/10, 128³    | 3,20 ms  | 3,30 ms  | 2,14 ms      | 313   |

---

## Evaluadas y descartadas

### 2026-12 — Lenia 3D: eje z de la FFT por franjas

Hacer directa, núcleo e inversa sobre z de a una franja por y (para que quede en caché) no mejora
al recorrido entero, ni a 64³ ni a 128³, con salteo o sin él. Ver 2026-12 (XX).

### 2026-12 — Lenia: columnas de la FFT por franjas

Transformar, multiplicar y antitransformar las columnas del espectro en franjas de 8 a 64
(para que cada una quede en caché) no mejora al recorrido entero: 512 × 512 4,63–4,93 ms
contra 4,40; 1024 × 1024 20,2–24,7 contra 18,4. Ver 2026-12 (XV).

### 2026-12 — Lenia: FFT 2D compleja y convolución directa

La FFT compleja fue la primera versión del prototipo: 2,3× (128²) a 3,2× (512²) más lenta que
la real, con la misma evolución hasta el redondeo. Ver 2026-12 (XIV). La convolución directa
no se implementó: con R=13 son ~530 multiplicaciones por celda (unas 35 M por paso a 256²) y
con R=36 ~4000, frente a un costo por FFT que no depende de R.

### 2026-12 — Modo 3D: vecinos como segunda textura 3D

La versión A del renderer del prototipo subía `neighbors` junto con `state` para que el
shader leyera el conteo de la celda impactada en una sola lectura. Duplica la subida por
generación (7–8 ms a 256³) sin ganancia medible de GPU: contar los 26 vecinos solo en el
punto de impacto cuesta menos que mover otro volumen entero. Ver 2026-12 (XIII).

### 2026-12 — Triangle: subir el estado a la textura directo desde la memoria WASM

Era el pendiente de la copia y subida (ver 2026-12 (X)). Las columnas del grid están en
la memoria WASM con un stride fijo (alto + 2, alineado a 16), así que un solo
`texSubImage2D` con `UNPACK_ROW_LENGTH = stride` las sube sin copiarlas a `_codes`
(funciona: sin error de GL). Pero la copia que ahorra mide **0.07 ms** (memcpy de 2.4 MB),
y la subida directa cuesta lo mismo que desde `_codes` (0.88 contra 0.93 ms en CPU, 0.67
contra 0.74 con `gl.finish`). Además el efecto de actividad escribe born/dying sobre la
copia: sin ella haría falta una segunda textura (subir `_activity`, otros 2.4 MB) o
volver a copiar. No vale la complejidad.

### 2026-12 — Triangle: bit de nacimiento siempre, o con dos bucles por bloque

Dos variantes previas al flag `withBorn` (ver 2026-12 (IX)), medidas con 2 repeticiones
intercaladas en headless contra el kernel sin bit:

- **Bit siempre:** regla 50 de 117 a 178 gen/s, pero `_applyRule` con la 110 pasó de 2.33
  a 2.53 ms y sus gen/s de 203 a 178 (−12%). El bit agrega 3–4 instrucciones por cambio
  en el bucle más caliente, y la 110 no lo usa (su actividad está pausada).
- **Dos bucles por bloque** (nacidas con la base `| 0x80000000`, después muertas; sin
  trabajo extra por cambio): peor. `_applyRule` 2.86–2.91 ms con la 110 y 1.94 ms con la
  50 (antes 1.67). Dos salidas de bucle por bloque fallan más en la predicción de saltos
  que las instrucciones que ahorran. Además rompía el orden celda a celda con el JS.

### 2026-06 — #3: `hex-engine.js` — `push({x,y})` → índice empaquetado

**Hipótesis:** asignar un objeto `{x, y}` por celda cambiada en `_stepSync` generaba
presión de GC; empaquetar a entero `(c<<16)|r` la eliminaría.

**Resultado:** **sin mejora medible.** Benchmark Hex B2/S1234 400×400 (200 steps, misma
semilla, población final idéntica 93646): empaquetado ~582–602 gen/s vs. objetos
~573–603 gen/s — iguales dentro del ruido. V8 maneja los objetos efímeros `{x, y}` en la
nursery sin costo apreciable, y el cómputo de los 6 vecinos domina el step. Además, en la
app real los grids hex ≥100×100 usan el Worker, por lo que el path síncrono ni siquiera
corre para grids grandes. **Revertido** — el cambio añadía churn (hex-engine + hex-renderer)
sin beneficio. Confirma el valor del criterio "solo se conserva lo que mejora el benchmark".

> **Reabierta y aplicada (2026-12).** Dos premisas cambiaron: (1) el batch de modos
> especiales corre Hex siempre por `_stepSync()` en el hilo principal, también en grids
> grandes; (2) con el loop pasado a column-major el cómputo de vecinos dejó de dominar.
> Re-medido en 1600×850 (~157k cambios/paso): objetos ~15.9 ms vs. empaquetado ~10.4 ms
> por step (**−35%**). Mismo criterio, otra conclusión con datos nuevos.

### 2026-08 — Tier 3: `langton-engine._DIRS` — objetos `{dx,dy}` → `Int8Array`

**Hipótesis:** el acceso `d.dx`/`d.dy` por hormiga en `step()` tenía overhead evitable
empaquetando las direcciones en un `Int8Array`.

**Resultado:** **descartada sin medir cambio útil.** El `step()` de Langton es O(nº de
hormigas), no O(N²): con 200 hormigas el paso completo mide **~0.006 ms** (≈165 000 gen/s).
No es un cuello de botella — el bucle de 200 iteraciones es despreciable frente al resto del
frame. Optimizarlo añade churn sin ganancia observable, igual que el caso #3 de Hex. El
acceso a propiedades de un objeto monomórfico pequeño ya es óptimo en V8.

### 2026-12 — Hex: un `Path2D` por color (un `fill()` por color)

**Hipótesis:** reemplazar el `beginPath` + `fill()` por celda de `_renderFull()` por hasta
tres `Path2D` (vivas, born, dying) con un único `fill()` cada uno.

**Resultado:** **mucho peor.** Medido en el navegador a pantalla completa: render
~19–26 ms → **~265 ms** (4 fps). Rasterizar un path con cientos de miles de subpaths es
mucho más lento en Chrome que muchos `fill()` pequeños. La paridad con un `ctx`/`Path2D`
simulado en Node había pasado: confirmaba el dibujo, no el costo. **Revertido** (7e99561);
lo resolvió el path pixel.

### 2026-12 — Triangle: `_applyRule` sin ramas

**Hipótesis:** el `if (next !== cur)` por celda del paso de Triangle falla la predicción
con patrones densos; escribir siempre la celda cambiada y avanzar el índice con
`next ^ cur` (y el vecino vertical por aritmética de paridad) lo evitaría — el mismo
patrón que funcionó en `_fillInstances`.

**Resultado:** **descartada.** Con un estado aleatorio estático (50%, ~930k cambios) la
variante bajaba de 46 a 21 ms, pero sobre la evolución real (A al 35%, reglas 50 y 110,
corridas intercaladas) no mejora: 9.0–9.6 → 10.4–18.7 ms (regla 50) y 15.3 → 16–34 ms
(regla 110). En la evolución real los cambios se agrupan y la rama se predice bien. Medir
sobre el caso real, no sobre un estado sintético.

## Pendientes (plan priorizado)

- Ninguno abierto.
