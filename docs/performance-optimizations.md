# Optimizaciones de Rendimiento — Motores

Registro de micro-optimizaciones aplicadas a los motores del autómata, con sus mediciones
antes/después. Toda optimización se valida con [`benchmark.html`](../benchmark.html), que
mide *step avg/p95*, *render avg* y *gen/s* por motor con warm-up configurable sobre grids
de 200² a 1000².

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

| 1600×850                                    | `Set`        | `DirtySet`  |
|---------------------------------------------|--------------|-------------|
| 92k marcas (add + recorrido + clear)        | 6.5 ms       | 0.6 ms      |
| Frame RD-2D (step + actividad + render)     | 11.7–18.1 ms | 8.3–11.4 ms |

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

---

## Evaluadas y descartadas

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

## Pendientes (plan priorizado)

- **Triangle — mismos patrones que GridRenderer/Hex.** `TriangleRenderer` usa `Set` para
  dirty y actividad (`_dirtyCells`, `_coolingCells`, `_dyingCells`). Candidato al esquema
  `DirtySet` + listas, si Triangle en grids grandes llegara a ser cuello de botella.
- **Tier 3 (menor)** — `triangle-engine._stepSync`: reemplazar `% w`/`% h` por ternarios
  en el path wrap (el patrón ya probado en `generations-engine`). Prioridad baja: en la app
  real el path síncrono de Triangle solo corre por debajo del umbral de worker
  (`TRIANGLE_THRESHOLD = 100`), es decir grids pequeños donde el trabajo total ya es mínimo;
  para grids grandes el cómputo lo hace `triangle-worker.js`. Medir antes de aplicar.
