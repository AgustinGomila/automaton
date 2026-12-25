# Autómata Celular Interactivo

![ES](https://flagcdn.com/w20/es.png) Español — ![EN](https://flagcdn.com/w20/gb.png) [English](README_en.md)

Simulador interactivo de autómatas celulares que corre íntegramente en el navegador, sin dependencias ni build system.
Soporta autómatas 2D clásicos con reglas B/S, ocho motores especiales, grids rectangulares independientes, edición
completa del grid e internacionalización ES/EN.

**[Experimentar en vivo](https://agustingomila.github.io/automaton/)**

---

## Características

### Autómata Estándar 2D

- Más de 30 reglas B/S predefinidas: Conway B3/S23, HighLife, Day & Night, Kauffman y muchas más
- Regla personalizada: define tus propios parámetros B/S. Con hasta 9 vecinos, un dígito por cantidad (`B3/S23`);
  con vecindades mayores, números y rangos separados por espacios (`34-45 50`), como Bosco's Rule en radio 5. Pegar
  una regla completa en los campos B/S (o en cualquier lugar con "Personalizada" seleccionada) la aplica, en las mismas
  notaciones que la cabecera de un RLE: `B345678/S014578`, `S23/B3`, Generations (`B2/S/C3`) o HROT
  (`R5,C0,S34-58,B34-45,NM`)
- Botón "Aleatoria" en todo modo con regla editable (Life-like/Generations/HROT, Hexagonal, Lenia, 3D, Langton,
  Wolfram, Triangular): genera una regla al azar dentro de la zona de las reglas conocidas del modo (nacimiento sin
  B0/B1, rangos en vecindades grandes, σ proporcional a μ en Lenia) y la aplica; en Lenia y 3D, sobre una siembra nueva
- Vecindad Moore (8 vecinos) o Von Neumann (4 vecinos), con radio configurable (1–10)
- Grid rectangular: ancho y alto independientes con bloqueo de proporción y presets
- Ajuste a la ventana: al iniciar y con el botón de ajuste el grid ocupa todo el espacio disponible; al cambiar de
  modo se reajusta a la geometría de la celda (Triangle y Hex ocupan distinto alto por fila), salvo que el tamaño se
  haya elegido a mano
- Pincel con trazo suavizado: usa todas las posiciones que registra el mouse (no solo una por frame) y las une con
  un spline Catmull-Rom, así un trazo rápido forma curvas en lugar de rectas; líneas finas, sin esquinas en L. Vale
  para todos los modos, incluidos Triangle y Hex. Cada trazo es un solo paso de deshacer
- Wrap toroidal configurable

### Motores Especiales

- **Wolfram 1D** — Autómatas elementales unidimensionales (reglas 0–255), evolución vertical u horizontal, soporte de
  dibujo libre como semilla
- **RD-2D** — Distinción Recursiva 2D con 16 estados codificando bordes N/S/E/W y regla XOR
- **ETA (Autómata Triangular Elemental)** — Grid triangular con reglas tipo Wolfram adaptadas, modo borde y modo
  vértice, destroboscopio
- **Generations** — Extensión multiestado de las reglas B/S con N estados de decaimiento y paleta de colores
  configurable
- **Ulam-Warburton** — Fractal bidimensional con dibujo libre y randomize
- **Hormiga de Langton** — Multi-agente y multi-color con reglas configurables y presets
- **WireWorld** — Simulación de circuitos electrónicos con 4 estados (vacío, cabeza, cola, conductor); dibujo libre,
  importación de circuitos en MCL, RLE y macrocell de Golly (`.mc`) con sus 4 estados, y exportación en MCL
- **Hexagonal** — Autómata Life-like sobre malla hexagonal (6 vecinos, coordenadas offset odd-r); reglas B/S con
  dígitos 0–6, presets incluidos y dibujo libre sobre la geometría hex
- **Autómatas 3D** — Volumen cúbico de 32³ a 256³ (128³ por defecto) con reglas de decaimiento en notación `S/B/C/N`
  (Moore de 26 vecinos o von Neumann de 6), bordes toroidales o cerrados, 19 ejemplos de Softology y TanTanDev con su
  siembra, regla editable en caliente y siembra por radio y densidad. Se ve con una cámara orbital (rotar, desplazar,
  acercar, autorrotación), color por estado, por distancia al centro o por vecinos vivos, oclusión ajustable, corte
  para ver el interior y borde de las celdas opcional (apagado por defecto). Respeta la cosmética del panel Efectos:
  paleta, colores y efecto de
  actividad
- **3D piramidal** — Opción Celda del modo 3D: cada cubo se divide en 6 pirámides con la punta en su centro, y cada una
  tiene 5 vecinas por cara. Reglas `B135/S02` o por número (0 a 4095), con 12 ejemplos: cristales y copos que crecen
  desde un cubo (reglas con B1) y bloques de osciladores (sin B1 nada sale de lo sembrado)
- **3D de dodecaedros rómbicos** — La tercera opción de Celda: celdas de 12 caras que llenan el espacio (la red de
  esferas
  apiladas de forma compacta), con 12 vecinas y reglas `S/B/C` con decaimiento. Tiene naves: 14 ejemplos con cinco
  naves distintas, entre ellas una de "Life 3333" de Carter Bays, colonias que largan naves y cristales. Siembra al
  azar, de una nave o de una flota
- **Lenia** — Autómata continuo de Bert Chan: estados de 0 a 1, núcleo radial de radio R (hasta miles de vecinos) y
  función de crecimiento con centro y ancho. 51 especies de [Chakazul/Lenia](https://github.com/Chakazul/Lenia)
  (una por grupo taxonómico, más Orbium, Gyrorbium y patrones de Life) que se descargan al activar el modo, en el
  selector del panel y en la barra de patrones (clic en el canvas: la coloca ahí, rotada o espejada, con su regla);
  regla
  editable en caliente (`R=13;T=10;b=1;m=0.15;s=0.015;kn=1;gn=1`), mundo con la proporción 1:1, 2:1 o 4:1 más
  cercana a la pantalla y lado mayor hasta 1024 (Auto según la especie), con los bordes del selector Bordes:
  toroidal, cilíndrico o plano (fuera del borde, vacío). La FFT exige lados potencia de 2 en los ejes que dan la
  vuelta; en los cerrados el mundo mide R menos y la FFT se rellena con esa franja de ceros, así cuesta lo mismo.
  Pincel suave, sopa aleatoria y paleta propia de 256 tonos (Viridis, Inferno, Jet, Océano, Monocromo).
  La población es la masa total
- **Lenia 3D** — La misma regla con núcleo esférico en un cubo toroidal (opción Espacio del panel de Lenia): 64³ por
  defecto o 128³, más lento. 34 especies 3D de Chakazul/Lenia (esferas, óvalos, poliedros, membranas), regla editable
  en caliente, sumar otra criatura al azar y sopa. Vista de niebla (densidad ajustable) o de superficie (umbral), corte
  del cubo para ver el interior, seguir a la criatura y la cámara y la paleta de los otros modos

### Edición e Interacción

- Dibujo libre, bote de pintura (flood fill) y selección rectangular
- Mover, copiar y pegar áreas seleccionadas con soporte de estados extendidos (Generations, WireWorld, Langton, RD-2D)
- Rotación de patrones (clic derecho o tecla R) y espejo horizontal (Alt + clic derecho)
- Historial undo/redo ilimitado (Ctrl+Z / Ctrl+Shift+Z)
- Importar patrones en formato RLE, macrocell de Golly (`.mc`) y MCL, y exportarlos en RLE y MCL (WireWorld). Si el
  patrón no entra, el grid se agranda; un archivo con regla WireWorld activa WireWorld y carga sus 4 estados (como el
  generador de números primos de `assets/primes.rle` y `assets/primes.mc`). La regla se exporta en la notación de Golly:
  `B3/S23` con Moore radio 1 y HROT con el resto de las vecindades (`R5,C0,S34-58,B34-45,NM`, `NN`, `N@…`).
  Al importar se aplica la regla del archivo con su vecindad: B/S (también `S/B` y el sufijo `V`), Generations
  (`/2/3`, `B2/S/C3`), HROT y Larger than Life con las vecindades de Golly que son un conjunto de vecinos: `NM`,
  `NN`, `N@…`, circular (`NC`), euclídea (`N2`), tableros (`NB`, `ND`), cruz (`N+`), aspa (`NX`), estrella (`N*`),
  numeral (`N#`), hexagonal (`NH`), asterisco (`NA`) y trípode (`N3`), que se cargan como vecindad personalizada
- Librería de patrones predefinidos filtrada por modo activo
- Randomize con densidad configurable

### Rendimiento

- **Dirty rendering**: solo re-renderiza las celdas modificadas, registradas en un `DirtySet` (lista densa
  `Uint32Array` + flag por celda, sin hashing); con más del 15% de celdas cambiadas pasa a render completo
- **ImageData + Uint32Array**: renderizado por pixel buffer — reemplaza N× fillRect por 1× putImageData
- **Dirty bounding box**: putImageData con dirty-rect, transfiriendo solo la región modificada al framebuffer
- **Módulo WASM** (`wasm-renderer.js`, fuente en `grid-fill.wat`): fill_full y fill_dirty compilados en WebAssembly,
  con memoria compartida con ImageData (zero-copy). Activo en todos los modos del grid rectangular; los que colorean
  por estado (RD-2D, Langton, WireWorld, Generations) resuelven su paleta dentro de WASM. El render completo siempre
  usa WASM; el dirty, a partir del 5% de celdas sucias (por debajo JS es más rápido)
- **Hexagonal por píxeles**: con hexágonos chicos, mapa píxel→celda precalculado y 1× putImageData en lugar de un
  path vectorial por celda
- **Lenia por FFT real** (`fft-convolution.js`): la convolución con el núcleo se calcula en el espectro, con costo
  independiente del radio; dos filas reales por FFT compleja y columnas transformadas de a filas enteras (sin copiar
  columnas), en radix-4 y sin reordenar. 512² baja de 34,7 ms con la FFT compleja a ~5 ms, con la misma evolución hasta
  el redondeo. El estado se cuantiza a 256 tonos una vez por frame y se pinta por el path de paleta en WASM.
  Saltea las columnas vacías y las que la criatura no alcanza: ~2× más rápido con una sola, mismo resultado
- **Lenia 3D en un worker**: la convolución por FFT real en tres ejes cuesta hasta ~6,5 ms por paso a 64³ y 55 ms a
  128³,
  así que no comparte el frame con el render: el worker hace los pasos que entran en 14 ms y devuelve el estado sin
  copias. La FFT saltea las filas vacías y las que la criatura no alcanza (1,5× y ~3× más rápido con una sola). El
  shader saltea el vacío con el máximo de cada bloque de 8³
- **Modo 3D**: paso incremental (los conteos de vecinos persisten y se corrigen solo alrededor de las celdas que
  nacen o mueren) que saltea por bloques el vacío sin vecinos vivos; render por ray marching (DDA) en WebGL2 sobre
  una textura 3D `R8UI` que se sube entera por generación, con los vecinos de la oclusión contados en el shader.
  Con celdas piramidales, un byte por cubo guarda las 6 y el paso es una lectura por cubo en una tabla de 4096;
  los dodecaedros rómbicos reusan el paso incremental sobre los puntos pares del volumen
- **3D — paso en WebAssembly SIMD** (`automaton3d-step-wasm.js`, fuente en `automaton3d-step.wat`): en cubos y
  dodecaedros rómbicos aplica la regla a 16 celdas por instrucción y suma los vecinos por filas; 3 a 5× más rápido
  que en JS, que queda como fallback sin soporte de SIMD
- **Efecto de actividad sin `Set`**: las edades born/dying se llevan en listas `Uint32Array` + flags `Uint8Array`
- **Bloques estables** (`stable-tiles.js`): en el hilo principal, el paso Moore radio 1 del modo estándar divide el
  grid en bloques de 8×8 y no calcula los que, con sus vecinos, están igual que dos generaciones atrás (quietos u
  oscilando con período 2): su próxima generación ya está en el back buffer. Life asentada en 560×560 pasa de 334 a
  960 gen/s; con mucha actividad vuelve al paso de todo el grid
- **Worker empaquetado en bits**: con Moore radio 1 el worker guarda 32 celdas por palabra y calcula 32 a la vez con
  sumadores de bits; la regla B/S se compila a una expresión de bits. En 1600×850 pasa de ~60 a ~780 gen/s con una
  sopa nueva
- **Worker pipelineado**: en modo estándar, los grids con lado ≥ 600 celdas calculan en un Web Worker; a máxima
  velocidad encadena lotes y ajusta los pasos por frame (N adaptativo) para sostener ~60 fps
- **Modos especiales por lotes**: avanzan N pasos por frame en el hilo principal con un único render y stats una vez
  por frame, con tope de tiempo para que el lote entre en el frame
- **Ulam-Warburton — frontier tracking O(perímetro)**: en lugar de escanear N² celdas por paso, mantiene un
  `Set<number>` de candidatos actualizado incrementalmente. A 1000×1000 el paso es equivalente al de 400×400
- **RD-2D — una sola pasada por paso**: el hot-loop calcula los 4 vecinos XOR inline, escribe el grid binario y
  cuenta la población en el mismo recorrido column-major
- **Vecindades de radio > 1**: Moore de cualquier radio cuenta vecinos con una suma de caja deslizante, O(N) sin
  importar el radio; Von Neumann y las vecindades custom suman columnas desplazadas sin módulos (Conway r3 ~35× más
  rápido)
- Renderer WebGL2 acelerado para el grid triangular (fallback a Canvas 2D); con triángulos chicos pinta por píxeles:
  el estado va como textura y un fragment shader resuelve el triángulo de cada píxel
- **Triangle — paso en WebAssembly SIMD** (`triangle-step-wasm.js`, fuente en `triangle-step.wat`): 16 triángulos
  por instrucción, con el grid en la memoria WASM (las columnas son vistas, sin copias); ~5× más rápido que en JS,
  que queda como fallback sin soporte de SIMD
- Grid de hasta 2000×2000 celdas
- 10 niveles de velocidad con control de pasos por frame

El detalle de cada optimización, con sus mediciones y las descartadas, está en
[`docs/performance-optimizations.md`](docs/performance-optimizations.md).

### UI

- Diseño responsivo: funciona en móvil y escritorio; en pantallas táctiles los menús de opciones son listas
  desplegables con el aspecto de la app, no el selector del sistema
- Instalable como app en celulares y escritorio, y funciona sin conexión después de la primera visita (ver
  [Instalar en el celular](#instalar-en-el-celular))
- Internacionalización ES/EN con cambio en caliente
- Notificaciones temporales no bloqueantes
- Fila de modos bajo la cabecera para elegir el tipo de autómata (Life-like 2D | Wolfram, RD-2D, Triangular, Hexagonal,
  Ulam-Warburton, Langton, WireWorld, Lenia | 3D); en pantallas angostas quedan solo los íconos. El panel izquierdo abre
  con
  las opciones del modo elegido: Reglas en Life-like 2D, o el panel propio de cada modo especial
- Indicador de modo activo con detalles de regla
- El panel izquierdo oculta lo que no tiene efecto en el modo activo: vecindad y radio fuera de Life-like, worker en
  los modos especiales, área de influencia donde la vecindad es otra (Wolfram, RD-2D, Triangular, Hexagonal, Langton,
  Lenia, 3D), efecto de actividad y colores que el modo no usa (p. ej. en WireWorld solo queda el fondo)
- Paletas de colores predefinidas (Clásica, Océano, Fuego, Bosque, Neón, Viridis, Monocromo) en el panel Efectos: fijan
  los colores de muerta, nacida, viva y muriendo, y la rampa de decaimiento de Generations y del modo 3D. Editar un
  color la deja como Personalizada; los modos que se activan después la respetan, y la elección se guarda en el
  navegador (`localStorage`)
- Paletas propias para los modos cuyos colores tienen significado, en el panel de cada uno, con una muestra por estado:
  WireWorld (cabeza, cola y conductor: Clásica, Cobre, Circuito, Neón, Monocromo), RD-2D (de 1 a 4 fronteras abiertas),
  Langton (un color por estado de la regla: Arcoíris o rampas Fuego, Océano, Viridis, Monocromo) y Lenia (rampa
  continua: Viridis, Inferno, Jet, Océano, Monocromo). Cada elección se guarda por separado
- Overlay de rendimiento (tecla I): gen/s, pasos por frame, fps, jitter, step ms, render ms; botón para copiar la
  lectura con su contexto (modo, grid, zoom, velocidad, navegador)
- Overlay de gráfico de población (tecla P): evolución de células por generación, con downsampling de toda la corrida

---

## Controles

### Ratón y Teclado en el Canvas

| Acción                                | Resultado                                          |
|---------------------------------------|----------------------------------------------------|
| Clic izquierdo                        | Dibuja celda o coloca patrón seleccionado          |
| Clic derecho                          | Rota el patrón seleccionado 90°                    |
| Alt + Clic derecho                    | Espeja el patrón seleccionado tal como se ve       |
| Arrastrar                             | Dibuja libremente                                  |
| Ctrl + Clic / Arrastrar               | Borra celdas                                       |
| Shift + Arrastrar                     | Selecciona área rectangular                        |
| Alt + Arrastrar                       | Pan (desplaza la vista toroidalmente)              |
| Alt + Rueda                           | Zoom centrado en el puntero                        |
| Ctrl + Arrastrar la selección         | Mueve el área                                      |
| Ctrl + Shift + Arrastrar la selección | Copia el área                                      |
| Escape                                | Cancela selección, patrón activo o bote de pintura |
| Delete                                | Borra el contenido de la selección                 |
| R                                     | Rota el patrón seleccionado                        |

En el modo 3D el puntero mueve la cámara y el volumen no se edita celda a celda (se siembra):

| Acción                           | Resultado                                  |
|----------------------------------|--------------------------------------------|
| Arrastrar                        | Rota la cámara                             |
| Clic derecho o Shift + Arrastrar | Desplaza la cámara                         |
| Rueda / Pellizco                 | Acerca o aleja                             |
| Doble clic o botón Recentrar     | Vuelve al encuadre inicial                 |
| A                                | Siembra de nuevo                           |
| G                                | Bordes de las celdas (opción del panel 3D) |

Lenia 3D usa los mismos controles de cámara; **A** siembra una sopa y **C** vacía el mundo.

En Lenia el pincel deposita una campana suave del radio del panel y la barra de patrones muestra las especies; no
hay balde, selección ni deshacer:

| Acción                           | Resultado                                        |
|----------------------------------|--------------------------------------------------|
| Clic / Arrastrar                 | Pincel suave                                     |
| Ctrl + Clic / Arrastrar          | Borra                                            |
| Clic con una especie de la barra | La coloca ahí, sin vaciar el mundo, con su regla |
| R / Clic derecho (Alt: espejo)   | Rota o espeja la especie elegida                 |
| Alt + Arrastrar                  | Desplaza el mundo (toroidal)                     |
| A                                | Sopa aleatoria en el centro                      |
| C                                | Vacía el mundo                                   |

### Atajos Globales

| Tecla            | Acción                      |
|------------------|-----------------------------|
| Espacio          | Ejecutar / Pausar           |
| S                | Paso siguiente              |
| +                | Aumentar velocidad          |
| -                | Reducir velocidad           |
| Ctrl + Z         | Deshacer                    |
| Ctrl + Shift + Z | Rehacer                     |
| A                | Aleatorio                   |
| B                | Bote de pintura             |
| I                | Overlay de rendimiento      |
| P                | Gráfico de población        |
| C                | Limpiar                     |
| G                | Mostrar / Ocultar grilla    |
| H                | Mostrar / Ocultar resaltado |
| ?                | Ayuda                       |

---

## Instalar en el celular

Abrir [la app](https://agustingomila.github.io/automaton/) en el navegador del teléfono:

- **Android** (Chrome, Edge, Samsung Internet): botón "Instalar app" al final del panel de menú, o "Instalar app" en el
  menú del navegador
- **iPhone / iPad**: Compartir → "Agregar a inicio"

Queda con su ícono, abre a pantalla completa y funciona sin conexión. Se actualiza sola al abrirla con conexión.

---

## Stack

- **Lenguaje**: JavaScript ES Modules (ES2022+), HTML5, CSS3
- **Renderizado**: Canvas 2D API, WebGL2, WebAssembly (WAT)
- **Concurrencia**: Web Workers
- **Sin frameworks, sin build system, sin dependencias externas**

---

## Arquitectura

### Módulos ES (ESM)

El proyecto usa ES Modules nativos del navegador. El punto de entrada es `scripts/main.js`
(`<script type="module">`). No hay bundler — el navegador resuelve el grafo de imports
directamente. Esto requiere servir los archivos desde un servidor HTTP (no funciona desde `file://`).

El worker (`automaton-worker.js`) permanece como script clásico — corre en un contexto Worker independiente
donde no necesita importar módulos del hilo principal.

### Capas

```
main.js  ←  punto de entrada único
│
├── rulesLoader / patternLoader    ← datos cargados antes de construir la UI
├── PatternManager                 ← librería de patrones filtrada por modo
├── CellularAutomaton              ← coordinador principal
│   ├── CellularAutomatonCore      ← motor matemático B/S
│   ├── GridRenderer               ← renderizado canvas/wasm
│   ├── GridWorkerManager          ← offload al worker
│   ├── SpecialEngineManager       ← lifecycle de motores especiales
│   ├── StateManager               ← historial undo/redo
│   ├── AnimationLoop              ← bucle RAF
│   ├── SimulationLimiter          ← límites de generación/población
│   └── EditCoordinator            ← operaciones de edición del grid
│
└── UIController                   ← coordinador de UI
    ├── CanvasController           ← interacción mouse/touch
    ├── DisplayController          ← header y estadísticas
    ├── SpecialModeController      ← activación de modos especiales
    ├── GridController             ← dimensiones y zoom
    ├── RuleController             ← selector de reglas B/S
    ├── NeighborhoodController     ← selector de vecindad
    ├── ImportExportController     ← RLE / MC / MCL
    ├── EffectsController          ← colores y efectos visuales
    └── PopulationChart            ← gráfico de población
```

Los controladores reciben callbacks inyectados en el constructor en lugar de referenciarse entre sí; la instancia
queda expuesta en `window.app` (`app.automaton`, `app.uiController`).

### Layout del Grid

El grid es column-major: `grid[x]` es un `Uint8Array` con la columna `x` (`grid[x][y]`). Los buffers planos (WASM,
workers) usan el índice `i = x·gh + y` y las celdas cambiadas viajan empaquetadas como `(x << 16) | y`. Los bucles
calientes recorren por columna.

### Bucle de Simulación

`AnimationLoop` (RAF) dispara el paso según el nivel de velocidad: los niveles 1–5 se modulan por intervalo y los
6–10 corren a cada frame con 1, 2, 4, 8 y 16 pasos por frame.

- **Modo estándar** (reglas B/S): `CellularAutomatonCore` en el hilo principal, o `automaton-worker.js` cuando
  `max(ancho, alto) ≥ AppConfig.WORKER.THRESHOLD` (600). A máxima velocidad el worker va pipelineado y los pasos por
  frame se ajustan solos para sostener ~60 fps.
- **Modos especiales**: `SpecialEngineManager.stepActive()` avanza el motor activo y devuelve un descriptor del paso
  (generación, población, celdas cambiadas, si continúa). Corren en el hilo principal en lotes con tope de tiempo
  (`WORKER.MAIN_THREAD_FRAME_MS`). La excepción es Lenia 3D, que calcula en su propio worker: el bucle le pide pasos y
  el estado llega después por `onEngineUpdate()`.

Los motores multiestado del grid rectangular (RD-2D, Langton, WireWorld, Generations) mantienen un `stateGrid` propio
sincronizado con el grid binario y colorean vía `renderer.setColorProvider(fn, {columns, palette})`. Triangle y
Hexagonal tienen geometría propia: traen su grid manager y su renderer, que reemplaza al del autómata mientras el modo
está activo; resize, zoom, coordenadas del mouse y dibujo se delegan al grid manager. El modo 3D también reemplaza el
renderer: un canvas WebGL2 cubre el área del canvas y recibe el mouse para la cámara, el volumen vive en su propio
motor y las herramientas que solo operan sobre el grid 2D se ocultan (clase `mode-3d` en `body`); Lenia 3D hace lo mismo
y comparte
con él la base de su renderer (`VolumeRendererBase`). Lenia 2D dibuja sobre
el grid rectangular sin usar `grid[][]`: su estado continuo vive en el motor, el grid de la app pasa al tamaño del
mundo (y vuelve
a su tamaño al salir) y el renderer lee el estado cuantizado como fuente de paleta.

### Bus de Eventos

La comunicación entre capas usa `eventBus` (singleton exportado de `event-bus.js`); los nombres de evento están en
la constante `Events` del mismo módulo.

| Evento                          | Emitido por                                             | Escuchado por                   |
|---------------------------------|---------------------------------------------------------|---------------------------------|
| `rules:loaded`                  | RulesLoader                                             | CellularAutomaton, UIController |
| `automaton:ready`               | CellularAutomaton                                       | main.js                         |
| `app:ready`                     | main.js                                                 | grid-autofit.js, UIController   |
| `stats:updated`                 | CellularAutomaton, TriangleEngine                       | UIController, PopulationChart   |
| `perf:update`                   | CellularAutomaton                                       | UIController                    |
| `automaton:ruleChanged`         | CellularAutomaton, EditCoordinator, CanvasController    | UIController                    |
| `automaton:runningChanged`      | CellularAutomaton, EditCoordinator, controladores de UI | UIController                    |
| `automaton:resized`             | CellularAutomaton                                       | UIController, GridController    |
| `automaton:neighborhoodChanged` | CellularAutomaton                                       | UIController                    |
| `automaton:wrapChanged`         | UIController                                            | UIController                    |
| `automaton:modeChanged`         | SpecialModeController                                   | CanvasController                |
| `automaton:filterChanged`       | SpecialModeUI, RuleController                           | PatternManager, UIController    |
| `pattern:selected`              | PatternManager                                          | PatternManager, UIController    |
| `pattern:rotationChanged`       | UIController, CanvasController                          | PatternManager                  |
| `pattern:updated`               | PatternManager                                          | PatternManager, UIController    |
| `pattern:cleared`               | PatternManager                                          | UIController                    |
| `patterns:rendered`             | PatternManager                                          | UIController                    |

### Carga Diferida de Motores Especiales

`SpecialEngineManager` carga los motores con `import()` dinámico la primera vez que se activan.
El navegador cachea el módulo — activaciones posteriores del mismo modo no producen ninguna
petición de red adicional.

Los modos Triangle, Hexagonal, 3D y Lenia 3D usan `Promise.all([...])` para cargar en paralelo todos sus
módulos (engine, grid manager y renderer).

---

## Estructura del Proyecto

```
automaton/
├── index.html                          # Entrada principal, estructura UI
├── benchmark.html                      # Benchmark de motores: step, render, GPU y gen/s
├── manifest.webmanifest                # App instalable: nombre, íconos y colores
├── sw.js                               # Service worker: copia para usar sin conexión
├── assets/
│   ├── rules.json                      # Reglas B/S predefinidas
│   ├── patterns.json                   # Librería de patrones
│   ├── lenia-species.json              # Especies de Lenia (Chakazul/Lenia, MIT)
│   └── lenia3d-species.json            # Especies de Lenia 3D (Chakazul/Lenia, MIT)
├── docs/
│   └── performance-optimizations.md    # Registro de optimizaciones con mediciones
├── images/                             # Favicon, íconos de la app y animaciones de ejemplo
├── styles/
│   └── main.css                        # Estilos globales
│
└── scripts/
    ├── main.js                         # Bootstrap ESM: carga datos, instancia módulos
    ├── grid-autofit.js                 # Ajuste automático del grid al espacio disponible
    │
    ├── utils/
    │   ├── config.js                   # AppConfig: límites, defaults y colores (export const)
    │   ├── circular-array.js           # Buffer circular para historial de población
    │   └── dirty-set.js                # DirtySet: conjunto de índices de celda sin hashing
    │
    ├── infrastructure/
    │   ├── event-bus.js                # EventBus singleton con on() / once() / emit()
    │   └── workers/
    │       ├── automaton-worker.js     # Worker estándar (script clásico, sin ESM)
    │       ├── grid-worker-manager.js  # Gestor del worker estándar
    │       └── lenia3d-worker.js       # Worker de Lenia 3D (módulo)
    │
    ├── core/
    │   ├── cellular-automaton.js       # Core CA: aplica reglas B/S, doble buffer
    │   ├── grid-manager.js             # Grid Uint8Array[], serialización, shift toroidal
    │   ├── neighborhood-calculator.js  # Moore / Von Neumann con radio configurable
    │   ├── stable-tiles.js             # Salteo de bloques estables del paso Moore r1
    │   ├── fft-convolution.js          # Convolución 2D toroidal por FFT real (Lenia)
    │   ├── fft-convolution-3d.js       # La misma en 3D (Lenia 3D)
    │   ├── hex-grid-manager.js         # Grid hexagonal pointy-top
    │   ├── triangle-grid-manager.js    # Grid triangular con lógica de vecindad
    │   └── engines/
    │       ├── rule-engine.js          # Motor de reglas B/S con fastpath Moore r1
    │       ├── special-engine-manager.js # Lifecycle de motores, import() dinámico
    │       ├── wolfram-engine.js       # Wolfram 1D (reglas 0-255)
    │       ├── rd2d-engine.js          # RD-2D 16 estados, vecinos inline, column-major
    │       ├── ulam-warburton-engine.js # UW fractal, frontier tracking O(perímetro)
    │       ├── langton-engine.js       # Langton multi-agente multi-color
    │       ├── wireworld-engine.js     # WireWorld 4 estados
    │       ├── hex-engine.js           # Motor hexagonal Life-like (6 vecinos, odd-r)
    │       ├── automaton3d-engine.js   # Motor 3D S/B/C/N: paso incremental con salteo del vacío
    │       ├── automaton3d-step-wasm.js # Paso de cubos y dodecaedros en WASM SIMD (volumen en su memoria)
    │       ├── automaton3d-step.wat    # Fuente WAT del paso 3D (embebido en base64)
    │       ├── pyramid3d-engine.js    # Motor 3D de pirámides: 6 por cubo, paso por tabla
    │       ├── rhombic3d-engine.js    # Motor 3D de dodecaedros rómbicos: 12 vecinas, naves
    │       ├── lenia-engine.js         # Lenia: estado continuo float64, núcleo y crecimiento
    │       ├── lenia3d-engine.js       # Lenia 3D: motor en el hilo principal, pide pasos al worker
    │       ├── lenia3d-simulation.js   # Lenia 3D: estado, núcleo esférico y paso (en el worker)
    │       ├── triangle-engine.js      # Motor ETA, paso por columna
    │       ├── triangle-step-wasm.js   # Paso de Triangle en WASM SIMD (grids sobre su memoria)
    │       ├── triangle-step.wat       # Fuente WAT del paso de Triangle (embebido en base64)
    │       └── generations-engine.js   # Generations multiestado
    │
    ├── rendering/
    │   ├── grid-renderer.js            # Canvas 2D, dirty rendering, activity effect
    │   ├── wasm-renderer.js            # WASM fill_full/fill_dirty, zero-copy con ImageData
    │   ├── grid-fill.wat               # Fuente WAT del módulo WASM (embebido en base64)
    │   ├── hex-renderer.js             # Hexagonal: por píxeles (radio chico) o path vectorial
    │   ├── triangle-renderer.js        # Canvas 2D para grid triangular (fallback)
    │   ├── triangle-webgl2-renderer.js # WebGL2 instanced para grid triangular
    │   ├── volume-renderer-base.js     # Base de los renderers de volumen: lienzo, cámara, área, GPU
    │   ├── lenia3d-renderer.js         # Lenia 3D: superficie o niebla por ray marching
    │   ├── volume-webgl2-renderer.js   # Modo 3D: ray marching del volumen en WebGL2
    │   ├── volume-shaders.js          # Modo 3D: shaders por tipo de celda (cubo, pirámide, dodecaedro)
    │   ├── orbit-camera.js             # Cámara orbital de los modos 3D (rotar, desplazar, acercar)
    │   └── visible-viewport.js         # Región visible del canvas: Hex y Triangle dibujan solo lo visible
    │
    ├── app/
    │   ├── automaton.js                # CellularAutomaton: coordinador principal
    │   ├── automaton-loop.js           # AnimationLoop (RAF + stepsPerFrame)
    │   ├── simulator-limiter.js        # Límites de generación y población
    │   ├── state-manager.js            # Undo/redo, copy/paste con engineStates
    │   └── edit-coordinator.js         # Randomize, clear, import, export, shift, undo/redo
    │
    ├── config/
    │   ├── rules.js                    # Utilidades de parseo B/S (parseRuleString, etc.)
    │   ├── rules-loader.js             # Singleton rulesLoader, emite rules:loaded
    │   ├── rules3d.js                  # Reglas 3D S/B/C/N: parseo y ejemplos con su siembra
    │   ├── palettes.js                 # Paletas por estado compartidas (2D y 3D) y rampa de decaimiento
    │   ├── mode-palettes.js            # Paletas propias de WireWorld, RD-2D, Langton y Lenia
    │   ├── lenia-rules.js              # Regla de Lenia en una línea y decoder RLE de las especies
    │   ├── random-rules.js             # Reglas al azar del botón "Aleatoria" de cada modo
    │   ├── patterns.js                 # PatternManager, rotateMatrix, getPatternWithRotation
    │   └── pattern-loader.js           # Singleton patternLoader, emite patterns:loaded
    │
    └── ui/
        ├── i18n.js                     # Singleton i18n + t(), avisa cambios con onLocaleChange()
        ├── ui-controller.js            # Coordinador principal de UI
        ├── canvas-controller.js        # Mouse/touch, dibujo, pan, selección
        ├── drawing-tool.js             # Pincel Bresenham sin esquinas en L + flood fill
        ├── stroke-smoother.js          # Suavizado del trazo (spline Catmull-Rom centrípeto)
        ├── selection-manager.js        # Selección rectangular, drag, copy/paste
        ├── display-controller.js       # Header: regla, vecindad, modo activo
        ├── special-mode-controller.js  # Activación/desactivación de modos especiales
        ├── special-mode-ui.js          # Paneles, toggles, indicadores de modo
        ├── ca3d-controller.js          # Panel del modo 3D: regla, volumen, siembra y vista
        ├── lenia-controller.js         # Panel de Lenia: especie, regla, mundo y pincel
        ├── lenia3d-controller.js       # Panel de Lenia 3D: especie, regla, cubo y vista
        ├── grid-controller.js          # Dimensiones del grid, zoom, autofit
        ├── grid-fit.js                 # Tamaño de grid que entra en pantalla por geometría (rect, triángulo, hex)
        ├── import-export-controller.js # Importación RLE, MC y MCL; exportación RLE y MCL
        ├── rule-neighborhood-controller.js # Selector B/S y grilla visual de vecindad
        ├── effects-controller.js       # Colores, activity effect, área de influencia
        ├── responsive-controller.js    # Adaptación móvil/escritorio
        ├── select-menu.js              # Lista de opciones de los <select> en pantallas táctiles
        ├── install-controller.js       # Botón "Instalar app" y registro del service worker
        ├── population-chart.js         # Overlay del gráfico de población (tecla P)
        ├── welcome-modal.js            # Modal de bienvenida
        ├── rle-codec.js                # Codec RLE (dos estados y multiestado)
        ├── macrocell-codec.js          # Decoder macrocell de Golly (.mc)
        └── mcl-codec.js                # Codec MCL (WireWorld)
```

---

## Despliegue

El proyecto no requiere build. Para servir localmente:

```bash
# Python
python3 -m http.server 8080

# Node.js
npx serve .

# VS Code
# Live Server extension → clic derecho en index.html → "Open with Live Server"
```

> Los módulos ES no funcionan desde `file://`. Es necesario un servidor HTTP.

El servidor debe servir los archivos `.js` con `Content-Type: application/javascript`.
El path del worker en `GridWorkerManager` es relativo al documento HTML (no al módulo que lo instancia) —
mantener esta convención.

---

## Desarrollo

No hay build, linter ni suite de tests. La sintaxis se chequea con Node:

```bash
node --input-type=module --check < scripts/ruta/al/modulo.js   # módulos ESM
node --check scripts/infrastructure/workers/automaton-worker.js # workers (scripts clásicos)
```

- **Benchmark**: `benchmark.html` (también enlazado desde el modal de ayuda) mide step avg/p95, render avg,
  tiempo hasta que termina la GPU (WebGL2) y gen/s por motor, incluidos Lenia, Lenia 3D y las tres celdas 3D.
  Cada optimización se valida con paridad A/B (misma semilla, corridas intercaladas, ≥2 repeticiones) y se registra
  en [`docs/performance-optimizations.md`](docs/performance-optimizations.md), incluidas las descartadas.
  El costo de rasterizar en canvas solo se mide en el navegador, con el overlay de rendimiento (tecla I).
- **WASM**: la fuente es `scripts/rendering/grid-fill.wat`; el binario va embebido en base64 en
  `WasmRenderer.WASM_BASE64`. Tras modificar el WAT: `wat2wasm grid-fill.wat -o grid-fill.wasm` y reemplazar el
  base64. Los pasos de Triangle y 3D siguen el mismo esquema, compilados con `wat2wasm --enable-simd`:
  `scripts/core/engines/triangle-step.wat` → `TriangleStepWasm.WASM_BASE64` y `automaton3d-step.wat` →
  `Automaton3DStepWasm.WASM_BASE64`.
- **Textos de UI**: se agregan en ambos diccionarios de `scripts/ui/i18n.js` (es y en) y se referencian en
  `index.html` con `data-i18n`.

---

## Referencias

- Conway's Game of Life: [Wikipedia](https://en.wikipedia.org/wiki/Conway%27s_Game_of_Life)
- Reglas de autómatas: [LifeWiki](https://conwaylife.com/wiki/)
- Autómatas de Wolfram: [Wikipedia](https://en.wikipedia.org/wiki/Elementary_cellular_automaton)
- Autómata triangular: [triangular-automata.net](https://triangular-automata.net)
- Louis Kauffman: [Mathematics Genealogy](https://www.mathgenealogy.org/id.php?id=4492)
- Dodecaedros rómbicos: Carter Bays, [Patterns for Simple Cellular Automata in a Universe of Dense-Packed
  Spheres](https://www.complex-systems.com/abstracts/v01_i05_a01/), Complex Systems 1 (1987)
- Autómatas 3D: [Softology](https://softologyblog.wordpress.com/2019/12/28/3d-cellular-automata-3/),
  [TanTanDev/3d_celluar_automata](https://github.com/TanTanDev/3d_celluar_automata),
  [williamyang98/3D-Cellular-Automata](https://github.com/williamyang98/3D-Cellular-Automata)
- Lenia: [Wikipedia](https://es.wikipedia.org/wiki/Lenia), [Chakazul/Lenia](https://github.com/Chakazul/Lenia) (código y
  especies, MIT © 2018 Bert Chan), B. W.-C. Chan, *Lenia — Biology of Artificial Life*, Complex Systems 28(3), 2019
- Ruliología: [Wolframcloud](https://www.wolframcloud.com/obj/international-essays/Published/WhatIsRuliology_ES.nb)