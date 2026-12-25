# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Proyecto

Simulador de autómatas celulares 100% en el navegador: JavaScript vanilla con ES Modules nativos, Canvas 2D,
WebGL2 y WebAssembly. **Sin build, sin dependencias y sin `package.json`** — no agregar ninguno al repo. Se publica
en GitHub Pages. Código, comentarios, documentación y commits están en español.

## Comandos

```bash
# Servir localmente (los ES Modules no cargan desde file://)
python -m http.server 8080

# Chequeo de sintaxis (no hay linter ni build)
node --input-type=module --check < scripts/ruta/al/modulo.js   # módulos ESM
node --check scripts/infrastructure/workers/automaton-worker.js # workers (scripts clásicos)
```

- **Pruebas en el navegador:** `node .claude/skills/probar-app/probar.mjs [prueba…]` compara la copia de trabajo con
  `HEAD` en Chrome headless (skill `probar-app`). No hay tests unitarios; `tests/` está en `.gitignore` y contiene
  harnesses locales.
- **Inspección de IntelliJ IDEA:** `node .claude/skills/inspeccionar/inspeccionar.mjs` (skill `inspeccionar`) busca
  código sin uso y defectos de CSS; con `--contra HEAD` muestra solo los avisos nuevos.
- **Revisión antes de commitear:** `.claude/hooks/check-commit.mjs` frena los `git commit` de Claude si fallan la
  sintaxis, las claves i18n, el árbol de los README, la lista de `sw.js`, el mensaje o aparece un `package.json`.
- **Formato:** todo archivo modificado pasa por el formateador de IntelliJ IDEA antes de commitearse. Lo corre ese mismo
  hook: si cambia algo frena el commit para revisar el diff, repetir el `git add` y reintentar. A mano:
  `node .claude/hooks/formatear.mjs` (funciona con el IDE abierto; no toca los JSON de `assets/`).
- **Copias y espejos:** el subagente `revisor-sincronia` revisa lo que el hook no ve (core y worker, WAT y base64,
  atajos, README es/en). Su tabla de pares se actualiza al agregar o quitar una copia.
- **Benchmark:** `benchmark.html` (abrir en el navegador servido) mide step avg/p95, render avg, GPU y gen/s por motor.
- **Micro-benchmarks en Node:** copiar `scripts/` fuera del repo, crear ahí un `package.json` temporal con
  `{"type":"module"}` e importar los motores reales. Nunca dejar ese `package.json` dentro del repo.
- **WASM:** la fuente es `scripts/rendering/grid-fill.wat`; el binario va embebido como base64 en
  `WasmRenderer.WASM_BASE64` (`wasm-renderer.js`). Al cambiar el WAT: `wat2wasm grid-fill.wat -o grid-fill.wasm` y
  pegar el base64 nuevo. Igual los pasos de Triangle y 3D (`core/engines/`, usan SIMD: `wat2wasm --enable-simd`):
  `triangle-step.wat` → `TriangleStepWasm.WASM_BASE64`, `automaton3d-step.wat` → `Automaton3DStepWasm.WASM_BASE64`.
  `wat2wasm` no está instalado: sirve el paquete npm `wabt` fuera del repo.

## Arquitectura

**Arranque:** `scripts/main.js` carga `assets/rules.json` y `assets/patterns.json`, crea `CellularAutomaton`
(`app/automaton.js`, coordinador de simulación) y `UIController` (`ui/ui-controller.js`, coordinador de UI, que
instancia los controladores de `ui/`). Las capas se comunican por `eventBus` (`infrastructure/event-bus.js`); los
controladores reciben callbacks inyectados en el constructor en lugar de referenciarse entre sí. La instancia queda
en `window.app` (`app.automaton`, `app.uiController`).

**Layout del grid:** column-major. `grid[x]` es un `Uint8Array` con la columna `x` (`grid[x][y]`); los buffers planos
(WASM, workers) usan `i = x·gh + y`. Las celdas cambiadas se pasan empaquetadas como `(x << 16) | y` (en Triangle el
bit 31 puede marcar que la celda nació: leer x como `(p >>> 16) & 0x7FFF`). Los bucles calientes recorren por columna.

**Bucle de simulación** (`AnimationLoop` en `app/automaton-loop.js`, RAF con 10 niveles de velocidad):

- *Modo estándar* (reglas B/S): `core/cellular-automaton.js` + `core/engines/rule-engine.js` en el hilo principal,
  o `automaton-worker.js` cuando `max(w, h) ≥ AppConfig.WORKER.THRESHOLD`. A máxima velocidad el worker va
  pipelineado con N pasos/frame adaptativo. En el hilo principal el paso Moore r1 saltea bloques estables
  (`core/stable-tiles.js`): toda escritura al grid fuera del paso debe pasar por `setCell`, `clear` o
  `invalidatePopulation()` del core (`updateStats()` la llama), o el salteo usa un historial roto. En el worker,
  Moore r1 guarda el grid empaquetado en bits (32 celdas por palabra) y la regla se compila a operaciones de bits;
  hacia afuera solo salen índices cambiados y valores.
- *Modos especiales*: `SpecialEngineManager.stepActive()` avanza el motor activo y devuelve un descriptor
  (`generation`, `population`, `changedCells`, `continued`…). Corren en el hilo principal en lotes con tope de tiempo
  (`WORKER.MAIN_THREAD_FRAME_MS`) y stats una vez por frame. Los de Hex y Triangle no tienen worker propio (se
  eliminó: el paso en el hilo principal medía menos que el costo de copiar el grid por resultado). La excepción es
  *Lenia 3D* (paso de 2–55 ms): `getAsyncEngine()` la saca de `stepActive()`, el bucle pide pasos con
  `requestSteps()` y el estado llega por `automaton.onEngineUpdate()`, que dibuja una vez por frame.

**Motores especiales** (`core/engines/*`): `special-engine-manager.js` los carga con `import()` dinámico al
activarlos y gestiona su ciclo de vida. Tres familias:

- *Sobre el grid rectangular* (RD-2D, Wolfram, Ulam-Warburton, Langton, WireWorld, Generations): los multiestado
  mantienen un `stateGrid` propio sincronizado con `grid[][]` (hook de edición `onCellSet`) y colorean vía
  `renderer.setColorProvider(fn, {columns, palette})`.
- *Con geometría propia* (Triangle, Hex): tienen su grid manager y **reemplazan el renderer** del autómata
  (`_originalRenderer` se restaura al desactivar). Resize, zoom, coordenadas de mouse y dibujo se delegan al
  manager (`onResize`, `onCellSizeChange`, `getCellCoords`, `onDrawCell`).
- *De volumen* (3D, Lenia 3D): renderer propio por ray marching sobre `VolumeRendererBase`, sin grid ni dibujo con el
  puntero (`body.mode-3d` oculta las herramientas 2D). El modo 3D tiene un motor por tipo de celda (`Cell3D`: cúbica,
  piramidal, dodecaedro rómbico) con la misma interfaz, y el renderer elige el shader según `engine.cell`. Lenia 3D
  comparte botón y panel con Lenia (selector Espacio), pero es otro modo: `body[data-mode="lenia"]`,
  `body[data-engine="lenia3d"]`.

**Render** (`rendering/`): `GridRenderer` hace dirty rendering (`utils/dirty-set.js`) y cae a render completo sobre
`RENDER.FULL_RENDER_THRESHOLD`. Path pixel: `ImageData` + `Uint32Array`, con WASM (framebuffer compartido) para
render completo y para dirty desde `RENDER.WASM_DIRTY_MIN_FRACTION`. La resolución de rasterizado (`_rcs`) puede ser
menor que el zoom de display (`cellSize`); CSS escala con `image-rendering: pixelated`. `HexRenderer` pinta por
píxeles con hexágonos chicos y por path vectorial con grandes; Triangle usa WebGL2 con fallback a Canvas 2D. Hex y
Triangle dibujan solo la región visible (`VisibleViewport`): `#canvas` queda con bitmap 1×1 y tamaño por CSS, y las
capas de dibujo cubren lo visible (con zoom alto el contenido supera los topes de canvas/WebGL).

**Configuración:** todo literal que afecte a más de un archivo vive en `AppConfig` (`utils/config.js`), documentado
con el porqué de cada valor.

## Convenciones

- **Worker:** `automaton-worker.js` es un script clásico (sin `import`); copia a mano funciones del core (p. ej. el
  conteo de vecinos de `neighborhood-calculator.js`), mantenerlas sincronizadas. Su ruta en `GridWorkerManager` es
  relativa al documento HTML, no al módulo.
- **i18n:** todo texto de UI se agrega en ambos diccionarios de `ui/i18n.js` (es y en); en `index.html` se referencia
  con `data-i18n`.
- **Sin conexión:** `sw.js` lista en `FILES` todo lo que la app carga; al agregar o quitar un `.js`, `.css` o `.json`
  hay que actualizarla (lo controla `check-commit.mjs`). No hay versión que subir: con conexión manda la red.
- **Documentación bilingüe:** `README.md` (es) y `README_en.md` (en) se mantienen en espejo — controles, atajos,
  características y árbol de estructura. Los atajos también figuran en el modal de ayuda de `index.html`.
- **Rendimiento:** cada optimización se valida con paridad A/B (misma semilla, corridas intercaladas por el warm-up
  del JIT, ≥2 repeticiones) y solo se conserva si mejora de forma medible. Se registra en
  `docs/performance-optimizations.md`, incluidas las descartadas en *Evaluadas y descartadas*. El costo de rasterizar
  en canvas **solo se mide en el navegador** (overlay de perf, tecla I): un canvas simulado en Node verifica qué se
  dibuja, no cuánto cuesta.
- **Commits:** en español, con prefijo `Perf:`, `Fix:`, `Feat:`, `Docs:`, `Cleanup:` o `Chore:`, sin línea
  `Co-Authored-By`.
- **Fines de línea:** el repo guarda LF y `core.autocrlf=true` deja CRLF en la copia de trabajo. Al editar archivos
  con scripts, preservar el fin de línea existente.
