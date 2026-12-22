/**
 * config.js — Configuración centralizada de la aplicación.
 *
 * Todos los literales numéricos y booleanos que afectan comportamiento
 * en más de un archivo viven aquí. Modificar este archivo es suficiente
 * para ajustar los límites globales de la app.
 *
 * Convención de uso:
 *   const { GRID, RENDER, WORKER, STATE } = window.AppConfig;
 */

export const AppConfig = Object.freeze({

    // =========================================================================
    // GRID
    // =========================================================================
    GRID: Object.freeze({
        /** Dimensiones por defecto al arrancar (celdas). */
        DEFAULT_WIDTH: 500,
        DEFAULT_HEIGHT: 500,

        /** Mínimo de celdas por eje. */
        MIN_CELLS: 20,

        /** Máximo de celdas por eje. */
        MAX_CELLS: 2000,

        /** Tamaño de celda por defecto (px). */
        DEFAULT_CELL_SIZE: 1,

        /** Rango de zoom (px/celda). */
        MIN_CELL_SIZE: 1,
        MAX_CELL_SIZE: 20,

        /** Intervalo de líneas de énfasis en la grilla visual. */
        MAJOR_INTERVAL: 10,

        /** Grilla visual activada por defecto. */
        DEFAULT_SHOW_GRID: false,

        /** Resaltado de líneas principales activado por defecto. */
        DEFAULT_SHOW_HIGHLIGHTS: false,

        /**
         * Padding del #canvas-container (10px × 2 lados = 20px) que se descuenta
         * del área disponible al calcular cuántas celdas caben en pantalla.
         * Debe coincidir con la propiedad padding del selector #canvas-container en main.css.
         */
        CANVAS_MARGIN: 20,
    }),

    // =========================================================================
    // RENDER
    // =========================================================================
    RENDER: Object.freeze({
        /** Umbral de % dirty cells para degradar a full-render (0-1). */
        FULL_RENDER_THRESHOLD: 0.15,

        /**
         * Fracción mínima de celdas sucias (0-1) para que el render dirty use
         * WASM. fill_dirty exige sincronizar grid, actividad y estado completos
         * (copias O(N)); con pocas celdas sucias no se amortizan y el path JS,
         * que escribe el mismo framebuffer, es más rápido. Cruce medido en
         * 1600×850: ~3.7% con celdas dispersas (sopa de Conway), >7% con celdas
         * agrupadas (RD-2D, mejor localidad para JS); cerca del cruce la
         * diferencia es ~0.3 ms, lejos WASM gana por varios ms.
         */
        WASM_DIRTY_MIN_FRACTION: 0.05,

        /**
         * cellSize máximo para usar el path ImageData/WASM (putImageData,
         * 1 transferencia/frame). Cubre todo el rango de zoom: el kernel pinta
         * bloques sólidos de cellSize×cellSize sin borde, igual a cualquier zoom.
         * Por encima de este valor (no alcanzable hoy: == MAX_CELL_SIZE) se usa
         * el path fillRect, que pinta celda a celda con un borde de 1px.
         */
        PIXEL_PATH_MAX_CELL_SIZE: 20,

        /**
         * Tope de píxeles del canvas (gridW×cellSize × gridH×cellSize) para
         * habilitar el path pixel. Por encima, el framebuffer RGBA extra sería
         * demasiado grande → se cae al path fillRect, que no asigna buffer propio.
         * 32M px ≈ 128 MB de buffer RGBA.
         */
        PIXEL_PATH_MAX_CANVAS_PIXELS: 32_000_000,

        /**
         * Radio de hexágono (px) máximo para que HexRenderer pinte por píxeles
         * (mapa píxel→celda + 1 putImageData) en lugar de un path vectorial por
         * celda. Con hexágonos chicos el costo por fill() domina: a radio 1 en
         * pantalla completa el render vectorial medía ~19–26 ms. Sin antialiasing:
         * bordes nítidos como el grid rectangular.
         */
        HEX_PIXEL_PATH_MAX_SIZE: 3,

        /**
         * Tope de píxeles del canvas hexagonal para el path pixel: el mapa
         * píxel→celda (Int32) y el buffer RGBA ocupan 4 B/px cada uno.
         * 8M px ≈ 64 MB entre ambos. Por encima se usa el path vectorial.
         */
        HEX_PIXEL_PATH_MAX_CANVAS_PIXELS: 8_000_000,

        /**
         * Lado de triángulo (px) máximo para que TriangleWebGL2Renderer pinte por
         * píxeles (estado como textura, un fragment shader resuelve el triángulo
         * de cada píxel) en lugar de una instancia por triángulo. A zoom 1 hay
         * más triángulos que píxeles (2.1M en ~0.9M px a pantalla completa) y
         * armar y subir las instancias (4–6 MB/frame) dominaba el render. Sin
         * antialiasing: bordes nítidos, como el path pixel de Hex.
         */
        TRIANGLE_PIXEL_PATH_MAX_SIZE: 2,

        /**
         * Frames de cooldown del efecto de actividad.
         * Controla cuántos frames permanece visible el color born/dying.
         */
        ACTIVITY_COOLDOWN: 3,

        /**
         * Fracción del grid que, si cambia en un paso, pausa el efecto de actividad
         * (poco visible y caro con tantos cambios). Los renderers de Triangle y Hex
         * la aplican al registrar, y TriangleEngine la usa para predecir si pedir
         * al kernel WASM el bit de nacimiento.
         */
        ACTIVITY_MAX_CHANGE_FRACTION: 0.2,

        /** Colores por defecto de los 4 estados binarios. */
        COLOR_DEAD: '#0f172a',
        COLOR_ALIVE: '#059669',
        COLOR_BORN: '#b9b610',
        COLOR_DYING: '#ef4444',
    }),

    // =========================================================================
    // WORKER
    // =========================================================================
    WORKER: Object.freeze({
        /**
         * max(gridWidth, gridHeight) mínimo para activar el Web Worker.
         * Por debajo de este valor el step corre en el hilo principal.
         */
        THRESHOLD: 600,

        /**
         * Intervalo (ms) de AnimationLoop que marca la banda de "máxima
         * velocidad" (niveles 6-10, todos con interval mínimo). En esa banda se
         * activan el pipeline del worker y el N adaptativo; por encima, las
         * velocidades bajas siguen moduladas por su intervalo.
         */
        MAX_SPEED_INTERVAL_MS: 16,

        /**
         * Objetivo de duración de frame (ms) para el N adaptativo. Con el worker
         * pipelineado, gen/s queda topado por el cómputo (~1/costo_por_paso)
         * independiente de N, así que se elige N para que cada frame dure ~esto
         * → ~60fps. Grid grande ⇒ N chico; grid chico ⇒ N grande.
         */
        TARGET_FRAME_MS: 16,

        /**
         * Presupuesto de frame (ms) para el batch de pasos de los modos
         * especiales, que corren en el hilo principal: pasos + render deben
         * entrar acá para sostener ~60fps. Menor que TARGET_FRAME_MS porque sin
         * worker no hay paralelismo, y se deja margen para composición y GC
         * dentro del vsync de ~16.7 ms.
         */
        MAIN_THREAD_FRAME_MS: 12,

        /** Tope de pasos/frame del N adaptativo (evita batches enormes en grids chicos). */
        MAX_ADAPTIVE_STEPS: 64,

        /** Suavizado EMA del N adaptativo (mayor = converge más rápido, más ruidoso). */
        ADAPTIVE_ALPHA: 0.25
    }),

    // =========================================================================
    // BLOQUES ESTABLES (paso Moore radio 1 del modo estándar)
    // =========================================================================
    /**
     * El paso estándar Moore r1 se saltea los bloques del grid que no pueden
     * cambiar: si un bloque y sus 8 vecinos quedaron iguales que dos generaciones
     * atrás (quietos u oscilando con período 2, como la "ceniza" de Life), la
     * próxima generación del bloque es la anterior, que ya está en el back buffer.
     * Ver StableTiles (core/stable-tiles.js). Solo en el hilo principal: el worker
     * empaqueta el grid en bits (stepMoore1Packed), más rápido en ambos casos.
     */
    STABLE_TILES: Object.freeze({
        /**
         * log2 del lado del bloque. 3 = bloques de 8×8: en una sopa de Life ya
         * asentada (1600×850, gen 6000) quedan ~1% de bloques por calcular, contra
         * 2% con 16×16 y 4% con 32×32; los bloques grandes casi siempre tienen
         * algún oscilador cerca.
         */
        SHIFT: 3,

        /**
         * Fracción de bloques a calcular a partir de la cual conviene el paso denso
         * (todo el grid, sin flags por bloque). Con todo activo el paso por bloques
         * cuesta ~10–20% más por la comparación contra el back buffer.
         */
        DENSE_FRACTION: 0.85,

        /**
         * Pasos densos entre sondeos: cada tanto se calcula un paso por bloques
         * (todo el grid, con flags) para ver si la actividad bajó.
         */
        PROBE_INTERVAL: 16,
    }),

    // =========================================================================
    // AUTÓMATAS 3D (modo especial CA3D)
    // =========================================================================
    VOLUME: Object.freeze({
        /**
         * Lados de volumen (cubo) ofrecidos. Medido en el navegador (RTX 2060,
         * reglas que llenan el volumen, velocidad máxima): 128³ a 120–350 gen/s,
         * 192³ a ~60–90, 256³ a 15–56, con el paso en JS (en WASM es 3–5× más rápido);
         * la subida de la textura cuesta ~4 ms a 256³. Múltiplos de 4: así las celdas
         * del cubo son múltiplo de 16, como pide el paso en WASM.
         */
        SIZES: Object.freeze([32, 64, 96, 128, 160, 192, 256]),

        /** Lado por defecto: holgado a 60 fps con cualquier regla de ejemplo. */
        DEFAULT_SIZE: 128,

        /** Regla de ejemplo al activar el modo (nombre en PRESETS_3D). */
        DEFAULT_PRESET: '445',

        /** La misma, para las celdas piramidales (id en PRESETS_PYRAMID). */
        DEFAULT_PYRAMID_PRESET: 'splittingFlake',

        /** La misma, para los dodecaedros rómbicos (id en PRESETS_RHOMBIC). */
        DEFAULT_RHOMBIC_PRESET: 'colony',

        /**
         * Oclusión por vecinos vivos (0 = sin oclusión): oscurece hasta esta
         * fracción las caras de las celdas rodeadas. Da la lectura de profundidad
         * que no da una luz plana.
         */
        DEFAULT_OCCLUSION: 0.55,

        /**
         * Ancho del borde de cada cubo (fracción del lado) con la grilla (G)
         * activa. Se apaga solo cuando el cubo mide pocos píxeles, para no
         * producir moiré.
         */
        BORDER_WIDTH: 0.06,

        /**
         * Tope de devicePixelRatio del lienzo 3D: el costo del ray marching es por
         * píxel, y por encima de 2 la mejora visual no compensa el costo.
         */
        MAX_DPR: 2,
    }),

    // =========================================================================
    // LENIA 3D (modo especial LENIA3D)
    // =========================================================================
    LENIA3D: Object.freeze({
        /**
         * Lados del mundo (cubo toroidal, potencia de 2 por la FFT). Medido en el
         * navegador (RTX 2060, Granome ventilans): 64³ a 154 gen/s (5,7 ms por paso),
         * 128³ a 15 gen/s (53 ms): por eso el segundo se ofrece como lento. Son de
         * antes del salteo del vacío: hoy valen con el mundo lleno, y una criatura
         * sola va 1,5× (64³) o ~3× (128³) más rápido de mediana.
         */
        SIZES: Object.freeze([64, 128]),

        /** Lado por defecto. */
        DEFAULT_SIZE: 64,

        /**
         * Presupuesto del worker por respuesta (ms): hace los pasos que entren y
         * devuelve el estado, así cada frame tiene uno nuevo sin que el hilo
         * principal espere. Algo menos que un frame de 60 fps por la cuantización.
         */
        RUN_BUDGET_MS: 14,

        /**
         * Lado de los bloques del mapa de ocupación (máximo por bloque, calculado en
         * el worker) con que el shader saltea el vacío.
         */
        BLOCK: 8,
    }),

    // =========================================================================
    // ESTADO / HISTORIAL
    // =========================================================================
    STATE: Object.freeze({
        /** Máximo de pasos en la pila de undo/redo. */
        MAX_HISTORY: 50,

        /** Máximo de muestras de población en el historial. */
        MAX_POPULATION_HISTORY: 100,
    }),

    // =========================================================================
    // VECINDAD
    // =========================================================================
    NEIGHBORHOOD: Object.freeze({
        /** Radio de vecindad por defecto. */
        DEFAULT_RADIUS: 1,

        /** Radio mínimo. */
        MIN_RADIUS: 1,

        /** Radio máximo. */
        MAX_RADIUS: 10,
    }),
});