import {AppConfig} from '../utils/config.js';
import {DirtySet} from '../utils/dirty-set.js';
import {WasmRenderer} from './wasm-renderer.js';

/**
 * GridRenderer — Renderizado visual del autómata celular sobre Canvas 2D.
 *
 * Soporta grids rectangulares (gridWidth × gridHeight).
 * Índice plano: x * gridHeight + y  (column-major, igual que GridManager).
 *
 * === OPTIMIZACIÓN DE GRILLA ===
 * Las líneas de grilla se dibujan en un canvas overlay DOM independiente
 * (position:absolute, pointer-events:none) ubicado encima del canvas principal.
 * Este overlay se construye UNA SOLA VEZ y permanece estático entre generaciones,
 * eliminando el mayor cuello de botella previo:
 *
 *   ANTES: O(N_dirty_cells) llamadas a drawImage(subimagen) por frame
 *   AHORA: 0 llamadas a drawImage en el hot-path de render
 *
 * El overlay sólo se reconstruye cuando cambia la configuración de grilla
 * (toggle, highlights, intervalo, resize).
 */
class GridRenderer {
    /**
     * @param {Object}   options
     * @param {HTMLCanvasElement} options.canvas
     * @param {HTMLElement}       options.container
     * @param {Function} options.getCell       — (x, y) => 0|1
     * @param {Function} options.getGridWidth  — () => number
     * @param {Function} options.getGridHeight — () => number
     * @param {number}   [options.gridWidth]   — valor inicial (sincronizado al primer resize)
     * @param {number}   [options.gridHeight]  — valor inicial
     * @param {number}   [options.cellSize]
     * @param {boolean}  [options.showGrid]
     * @param {boolean}  [options.showActivityEffect]
     * @param {boolean}  [options.showGridHighlights]
     * @param {number}   [options.gridMajorInterval]
     * @param {Uint8Array[]} [options.getGridColumns]
     */
    constructor(options) {
        if (!options.canvas) throw new Error('GridRenderer: canvas requerido');
        if (typeof options.getCell !== 'function') throw new Error('GridRenderer: getCell requerido');
        if (typeof options.getGridWidth !== 'function') throw new Error('GridRenderer: getGridWidth requerido');
        if (typeof options.getGridHeight !== 'function') throw new Error('GridRenderer: getGridHeight requerido');

        this.canvas = options.canvas;
        this.ctx = this.canvas.getContext('2d');
        this.container = options.container;

        this._getCell = options.getCell;
        this._getGridWidth = options.getGridWidth;
        this._getGridHeight = options.getGridHeight;
        // Callback opcional para acceso directo al grid column-major (habilita path WASM)
        this._getGridColumns = options.getGridColumns || null;

        this.config = {
            showGrid: options.showGrid !== false,
            showActivityEffect: options.showActivityEffect !== false,
            cellSize: Math.max(AppConfig.GRID.MIN_CELL_SIZE, Math.min(options.cellSize || AppConfig.GRID.DEFAULT_CELL_SIZE, AppConfig.GRID.MAX_CELL_SIZE)),
            gridWidth: Math.max(AppConfig.GRID.MIN_CELLS, Math.min(options.gridWidth || 200, AppConfig.GRID.MAX_CELLS)),
            gridHeight: Math.max(AppConfig.GRID.MIN_CELLS, Math.min(options.gridHeight || 200, AppConfig.GRID.MAX_CELLS)),
            /** Intervalo entre líneas de énfasis. 0 = desactivado. */
            gridMajorInterval: options.gridMajorInterval ?? AppConfig.GRID.MAJOR_INTERVAL,
            /** Mostrar líneas mayores de énfasis independientemente de showGrid. */
            showGridHighlights: options.showGridHighlights !== false
        };

        /**
         * Resolución de render (px/celda con la que se rasteriza el canvas),
         * potencialmente menor que config.cellSize (el zoom de display). El
         * canvas se rasteriza a gridWidth·_rcs y CSS lo agranda a gridWidth·cellSize
         * con image-rendering:pixelated. Cacheado; se recalcula en cada resize.
         */
        this._rcs = this._computeRenderCellSize();

        // Dirty rendering: índices planos de celdas a repintar (lista + flags, sin hashing)
        this._dirtyCells = new DirtySet(this.config.gridWidth * this.config.gridHeight);
        this._fullDirtyPending = false;

        // Efecto de actividad: listas densas (typed arrays) de celdas enfriando
        // tras nacer/morir + flag de pertenencia por celda. Ver _initActivityBuffers.
        this._activityCooldown = AppConfig.RENDER.ACTIVITY_COOLDOWN;
        this._initActivityBuffers();

        /**
         * Flag de validez del overlay. true = overlay DOM está construido y sincronizado.
         * Se pone a null/false cuando la config cambia para forzar reconstrucción.
         * Ya NO almacena un canvas offscreen — el overlay vive en el DOM.
         */
        this._subtleGridCache = null;

        /**
         * Canvas DOM overlay que contiene las líneas de grilla.
         * Posicionado con CSS absolute sobre el canvas principal.
         * Se construye una vez; permanece estático durante la simulación.
         */
        this._gridOverlay = null;
        this._gridOverlayCtx = null;

        // Proveedor de color personalizado (LangtonEngine multi-color)
        this._colorProvider = null;
        // Fuente de estado opcional del provider ({columns, palette}): habilita
        // el path pixel por paleta, sin callback por celda. Ver setColorProvider.
        this._stateSource = null;

        // ── Path ImageData (cellSize ≤ 3) ─────────────────────────────────────
        // Uint32Array comparte buffer con ImageData; putImageData = 1 call/frame.
        this._pixelBuf = null;   // Uint32Array — pixels en formato RGBA uint32 LE
        this._imageData = null;   // ImageData   — vista sobre el mismo buffer
        this._colorCache = new Map(); // CSS string → uint32, evita re-parseo
        this._dead32 = 0;      // Base colors pre-parseados para el hot-path
        this._alive32 = 0;
        this._born32 = 0;
        this._dying32 = 0;
        this._initPixelBuffer();

        // ── WasmRenderer (path WASM, activo si disponible y !colorProvider) ──
        this._wasmR = null;
        this._initWasm();

        // Colores configurables por estado
        this.colorDead = AppConfig.RENDER.COLOR_DEAD;   // 0→0
        this.colorBorn = AppConfig.RENDER.COLOR_BORN;   // 0→1
        this.colorAlive = AppConfig.RENDER.COLOR_ALIVE;  // 1→1
        this.colorDying = AppConfig.RENDER.COLOR_DYING;  // 1→0

        this._resizeCanvas();
    }

    // =========================================
    // GETTERS DE CONVENIENCIA
    // =========================================

    /** Ancho lógico actual del grid (puede diferir de config si se sincronizó externamente). */
    get gridWidth() {
        return this.config.gridWidth;
    }

    get gridHeight() {
        return this.config.gridHeight;
    }

    get hasDirtyCells() {
        return this._fullDirtyPending || this._dirtyCells.size > 0;
    }

    get dirtyCount() {
        return this._dirtyCells.size;
    }

    /** Duplica la capacidad de una lista de actividad conservando su contenido. */
    static _growList(list) {
        const grown = new Uint32Array(list.length * 2);
        grown.set(list);
        return grown;
    }

    /**
     * Edades de actividad + listas de celdas en enfriamiento.
     *
     * Invariante: una celda enfría (nacimiento) sii _activityAges[i] < cooldown;
     * ídem muerte con _dyingAges. Las listas (_coolingList/_dyingList) contienen
     * esas celdas SIN duplicados (flags _inCooling/_inDying) y pueden arrastrar
     * entradas obsoletas — celdas que cambiaron de estado antes de expirar —, que
     * se descartan en el próximo barrido al ver su edad ≥ cooldown. Reemplaza dos
     * Set: sin hashing ni allocations por celda cambiada en el hot-path.
     */
    _initActivityBuffers() {
        const total = this.config.gridWidth * this.config.gridHeight;
        this._activityAges = new Uint8Array(total).fill(this._activityCooldown);
        this._dyingAges = new Uint8Array(total).fill(this._activityCooldown);
        this._inCooling = new Uint8Array(total);
        this._inDying = new Uint8Array(total);
        this._coolingList = new Uint32Array(1024);
        this._dyingList = new Uint32Array(1024);
        this._coolingLen = 0;
        this._dyingLen = 0;
    }

    // =========================================
    // MARCADO DE CELDAS SUCIAS
    // =========================================

    markDirty(x, y) {
        if (!this._fullDirtyPending) {
            this._dirtyCells.add(x * this.config.gridHeight + y);
        }
    }

    markDirtyIndex(index) {
        if (!this._fullDirtyPending) {
            this._dirtyCells.add(index);
        }
    }

    /**
     * Marca todo el grid para re-renderizado en O(1).
     * Las llamadas a markDirty posteriores se ignoran hasta que render() consuma el flag.
     */
    markAllDirty() {
        this._fullDirtyPending = true;
        this._dirtyCells.clear();
    }

    // =========================================
    // RENDER PRINCIPAL
    // =========================================

    render(options = {}) {
        if (!this._fullDirtyPending && this._dirtyCells.size === 0) return;

        // UMBRAL: Si más del 15% del grid está sucio, hacer render completo
        const totalCells = this.config.gridWidth * this.config.gridHeight;
        if (!this._fullDirtyPending && this._dirtyCells.size > totalCells * AppConfig.RENDER.FULL_RENDER_THRESHOLD) {
            this._fullDirtyPending = true;
        }

        if (this._fullDirtyPending) {
            this._forceFullRender();
            this._fullDirtyPending = false;
        } else {
            this._renderDirtyCells();
        }

        this._dirtyCells.clear();
    }

    // =========================================
    // CONFIGURACIÓN
    // =========================================

    setConfig(key, value) {
        if (!(key in this.config)) {
            console.warn(`GridRenderer: config key "${key}" desconocida`);
            return false;
        }
        const oldValue = this.config[key];
        this.config[key] = value;

        if (key === 'showGrid' && oldValue !== value) {
            this._subtleGridCache = null;
            this.markAllDirty();
        }
        if (key === 'showGridHighlights' && oldValue !== value) {
            this._subtleGridCache = null;
            this.markAllDirty();
        }
        if (key === 'gridMajorInterval' && oldValue !== value) {
            this._subtleGridCache = null;
            this.markAllDirty();
        }
        if (key === 'showActivityEffect' && oldValue !== value) {
            this.markAllDirty();
        }
        return true;
    }

    getConfig(key) {
        return this.config[key];
    }

    toggleGrid() {
        this.config.showGrid = !this.config.showGrid;
        this._subtleGridCache = null;
        return this.reGrid();
    }

    toggleGridHighlights() {
        this.config.showGridHighlights = !this.config.showGridHighlights;
        this._subtleGridCache = null;
        this.markAllDirty();
        return this.config.showGridHighlights;
    }

    /** Fuerza re-render completo y retorna el estado actual de showGrid. */
    reGrid() {
        this.markAllDirty();
        return this.config.showGrid;
    }

    /** Wrapper público de _resizeCanvas() para special-mode-controller. */
    resizeCanvas() {
        this._resizeCanvas();
    }

    /**
     * Redimensiona el renderer para un nuevo grid.
     * @param {number} gridWidth
     * @param {number} [gridHeight=gridWidth] — omitir para cuadrado
     * @param {number} [cellSize]             — omitir para no cambiar
     */
    resize(gridWidth, gridHeight = gridWidth, cellSize) {
        this.config.gridWidth = Math.max(AppConfig.GRID.MIN_CELLS, Math.min(gridWidth, AppConfig.GRID.MAX_CELLS));
        this.config.gridHeight = Math.max(AppConfig.GRID.MIN_CELLS, Math.min(gridHeight, AppConfig.GRID.MAX_CELLS));
        if (cellSize !== undefined) {
            this.config.cellSize = Math.max(AppConfig.GRID.MIN_CELL_SIZE, Math.min(cellSize, AppConfig.GRID.MAX_CELL_SIZE));
        }

        this._initActivityBuffers();
        this._dirtyCells.reset(this.config.gridWidth * this.config.gridHeight);
        this._fullDirtyPending = false;
        this._subtleGridCache = null;  // Fuerza reconstrucción del overlay

        // Recalcular resolución de render antes de dimensionar buffer/WASM.
        this._rcs = this._computeRenderCellSize();

        this._initPixelBuffer();       // Reinicializar buffer para nuevas dimensiones/cellSize
        this._initWasm();               // Reinicializar WASM para nuevas dimensiones
        this._resizeCanvas();
        this.markAllDirty();
    }

    // =========================================
    // EFECTO DE ACTIVIDAD
    // =========================================

    /**
     * Avanza los contadores de actividad.
     * Índice plano: x * gridHeight + y
     *
     * @param {Uint32Array|Array} changedBuffer — índices planos
     * @param {number}            [changedCount]
     */
    updateActivityAges(changedBuffer, changedCount) {
        const cooldown = this._activityCooldown;
        const gridHeight = this.config.gridHeight;
        const count = changedCount !== undefined ? changedCount : changedBuffer.length;
        const ages = this._activityAges;
        const dAges = this._dyingAges;
        const inCooling = this._inCooling;
        const inDying = this._inDying;
        // Lectura directa de columnas: evita getCell() → core → gridManager por celda.
        const cols = this._getGridColumns ? this._getGridColumns() : null;
        let cooling = this._coolingList, coolingLen = this._coolingLen;
        let dying = this._dyingList, dyingLen = this._dyingLen;

        for (let i = 0; i < count; i++) {
            const index = changedBuffer[i];
            const x = (index / gridHeight) | 0;
            const y = index - x * gridHeight;
            if (cols ? cols[x][y] : this._getCell(x, y)) {
                ages[index] = 0;
                dAges[index] = cooldown;   // su entrada en _dyingList queda obsoleta
                if (!inCooling[index]) {
                    if (coolingLen === cooling.length) cooling = this._coolingList = GridRenderer._growList(cooling);
                    cooling[coolingLen++] = index;
                    inCooling[index] = 1;
                }
            } else {
                dAges[index] = 0;
                ages[index] = cooldown;    // su entrada en _coolingList queda obsoleta
                if (!inDying[index]) {
                    if (dyingLen === dying.length) dying = this._dyingList = GridRenderer._growList(dying);
                    dying[dyingLen++] = index;
                    inDying[index] = 1;
                }
            }
        }

        const dirty = this._fullDirtyPending ? null : this._dirtyCells;

        // Avanzar cooldown de nacimientos (compactando la lista in-place)
        let w = 0;
        for (let r = 0; r < coolingLen; r++) {
            const index = cooling[r];
            const age = ages[index];
            if (age >= cooldown) {         // obsoleta: murió antes de expirar
                inCooling[index] = 0;
                continue;
            }
            ages[index] = age + 1;
            if (age + 1 >= cooldown) {     // expiró: repintar con el color base
                inCooling[index] = 0;
                if (dirty) dirty.add(index);
                continue;
            }
            cooling[w++] = index;
        }
        this._coolingLen = w;

        // Avanzar cooldown de muertes
        w = 0;
        for (let r = 0; r < dyingLen; r++) {
            const index = dying[r];
            const age = dAges[index];
            if (age >= cooldown) {         // obsoleta: renació antes de expirar
                inDying[index] = 0;
                continue;
            }
            dAges[index] = age + 1;
            if (age + 1 >= cooldown) {
                inDying[index] = 0;
                if (dirty) dirty.add(index);
                continue;
            }
            dying[w++] = index;
        }
        this._dyingLen = w;
    }

    resetActivity() {
        this._coolingLen = 0;
        this._dyingLen = 0;
        this._inCooling.fill(0);
        this._inDying.fill(0);
        this._activityAges.fill(this._activityCooldown);
        this._dyingAges.fill(this._activityCooldown);
        this.markAllDirty();
    }

    // =========================================
    // COLOR PROVIDER
    // =========================================

    /**
     * @param {Function|null} fn — (cellIndex) → color CSS | null (null = color base)
     * @param {Object|null} [stateSource] — descripción equivalente a `fn` para los
     *   motores que colorean como `palette[stateGrid[x][y]]`:
     *   { columns: () => Uint8Array[] (column-major), palette: () => (string|null)[] }.
     *   Con ella los paths pixel resuelven el color por lookup en una paleta uint32
     *   (convertida 1 vez por frame) en lugar de invocar `fn` por celda. `fn` se
     *   sigue usando en los paths fillRect.
     */
    setColorProvider(fn, stateSource = null) {
        this._colorProvider = fn || null;
        this._stateSource = fn ? stateSource : null;
        this._colorCache.clear(); // Invalidar colores parseados del provider anterior
        this.markAllDirty();
    }

    /**
     * Paleta uint32 de la fuente de estado para este frame, o null si no hay
     * fuente o su grid aún no existe (→ path por callback, que da color base).
     * Entradas null/ausentes quedan en 0 (alpha 0, imposible en un color parseado)
     * = "sin color propio".
     * @returns {{cols: Uint8Array[], pal32: Uint32Array}|null}
     */
    _resolveStatePalette() {
        const src = this._stateSource;
        if (!src) return null;
        const cols = src.columns();
        const palette = src.palette();
        if (!cols || !palette) return null;
        const pal32 = new Uint32Array(256);
        const n = Math.min(palette.length, 256);
        for (let i = 0; i < n; i++) {
            if (palette[i]) pal32[i] = this._parseCssColor(palette[i]);
        }
        return {cols, pal32};
    }

    // =========================================
    // MOUSE → CELDA
    // =========================================

    getCellFromMouse(e) {
        const rect = this.canvas.getBoundingClientRect();
        const scaleX = this.canvas.width / this.canvas.offsetWidth;
        const scaleY = this.canvas.height / this.canvas.offsetHeight;

        const canvasX = (e.clientX - rect.left) * scaleX;
        const canvasY = (e.clientY - rect.top) * scaleY;

        // scaleX/scaleY ya convierten de px CSS (display) a px de canvas (render),
        // por lo que canvasX/canvasY están en resolución de render → dividir por _rcs.
        const {gridWidth, gridHeight} = this.config;
        const rcs = this._rcs;
        return {
            x: Math.max(0, Math.min(Math.floor(canvasX / rcs), gridWidth - 1)),
            y: Math.max(0, Math.min(Math.floor(canvasY / rcs), gridHeight - 1))
        };
    }

    // =========================================
    // LIFECYCLE
    // =========================================

    destroy() {
        this._destroyGridOverlay();
        this._dirtyCells.clear();
        this._subtleGridCache = null;
        this._activityAges = null;
        this._dyingAges = null;
        this._inCooling = null;
        this._inDying = null;
        this._coolingList = null;
        this._dyingList = null;
        this._coolingLen = 0;
        this._dyingLen = 0;
        this._fullDirtyPending = false;
        this.ctx = null;
        this.canvas = null;
        this.container = null;
        this._getCell = null;
        this._colorProvider = null;
        this._stateSource = null;
        this._getGridWidth = null;
        this._getGridHeight = null;
        this._getGridColumns = null;
        this._wasmR = null;
    }

    // =========================================
    // WASM RENDERER
    // =========================================

    /**
     * Resolución de render (px/celda con la que se rasteriza el canvas).
     *
     * Es el mayor valor ≤ cellSize tal que el canvas (gridWidth·r × gridHeight·r)
     * no supere PIXEL_PATH_MAX_CANVAS_PIXELS. Mientras el canvas cabe en ese
     * presupuesto, render == display (nitidez nativa). En zoom alto, la resolución
     * se topa y CSS agranda el bitmap con image-rendering:pixelated — como las
     * celdas son color plano, el escalado por GPU es visualmente idéntico a
     * rasterizar a cellSize, pero a costo constante (sin salto al path fillRect).
     * @returns {number}
     */
    _computeRenderCellSize() {
        const {gridWidth, gridHeight, cellSize} = this.config;
        const budget = AppConfig.RENDER.PIXEL_PATH_MAX_CANVAS_PIXELS;
        const rMax = Math.max(1, Math.floor(Math.sqrt(budget / (gridWidth * gridHeight))));
        return Math.min(cellSize, rMax);
    }

    /**
     * El path pixel (ImageData/WASM, 1 putImageData/frame) es viable si:
     *   - la resolución de render está dentro de PIXEL_PATH_MAX_CELL_SIZE, y
     *   - el framebuffer RGBA del canvas no supera PIXEL_PATH_MAX_CANVAS_PIXELS.
     *
     * Con _rcs adaptativo esto es prácticamente siempre cierto; se mantiene como
     * red de seguridad → si fallara, se usa el path fillRect (celda a celda).
     * @returns {boolean}
     */
    _pixelPathViable(gridWidth, gridHeight, renderCellSize) {
        if (renderCellSize > AppConfig.RENDER.PIXEL_PATH_MAX_CELL_SIZE) return false;
        const canvasPixels = gridWidth * renderCellSize * gridHeight * renderCellSize;
        return canvasPixels <= AppConfig.RENDER.PIXEL_PATH_MAX_CANVAS_PIXELS;
    }

    /**
     * Inicializa WasmRenderer si se cumplen todas las condiciones:
     *   - getGridColumns provisto (acceso directo al grid column-major)
     *   - el path pixel es viable a la resolución de render _rcs
     *   - WasmRenderer disponible en el entorno
     *
     * Si alguna falla, _wasmR = null y el path JS es el fallback.
     */
    _initWasm() {
        const {gridWidth, gridHeight} = this.config;
        const rcs = this._rcs;
        if (!this._getGridColumns
            || !this._pixelPathViable(gridWidth, gridHeight, rcs)
            || typeof WasmRenderer === 'undefined') {
            this._wasmR = null;
            return;
        }
        if (this._wasmR) {
            this._wasmR.reinit(gridWidth, gridHeight, rcs);
        } else {
            this._wasmR = new WasmRenderer(gridWidth, gridHeight, rcs);
        }
        if (!this._wasmR.available) {
            this._wasmR = null;
            return;
        }
        // Framebuffer único: los paths JS escriben sobre el pixel buffer WASM,
        // así cada frame puede elegir JS o WASM sin desincronizar la imagen.
        this._pixelBuf = this._wasmR.pixelBuf32;
        this._imageData = this._wasmR.imageData;
        this._pixelBuf.fill(this._parseCssColor(this.colorDead));
    }

    /**
     * True si el path WASM está activo para este frame. Con colorProvider solo
     * si viene con fuente de estado (paleta resuelta dentro de WASM); un
     * provider sin ella requiere callbacks JS por celda.
     */
    _useWasm() {
        return this._wasmR !== null && (!this._colorProvider || this._stateSource !== null);
    }

    /**
     * Sube estado y paleta del provider a la memoria WASM.
     * @returns {boolean} true si el frame debe colorear por paleta
     */
    _syncWasmPalette() {
        const sp = this._colorProvider ? this._resolveStatePalette() : null;
        if (!sp) return false;
        this._wasmR.syncState(sp.cols);
        this._wasmR.setPalette(sp.pal32);
        return true;
    }

    // =========================================
    // PIXEL BUFFER — PATH ImageData
    // =========================================

    /**
     * Asigna el buffer de píxeles compartido entre Uint32Array e ImageData,
     * dimensionado a la resolución de render _rcs (no al zoom de display).
     * Es el path dominante: 1 putImageData/frame en lugar de N fillRect.
     *
     * Solo se omite (→ path fillRect) si _pixelPathViable falla, caso que el
     * _rcs adaptativo evita salvo configuraciones extremas.
     */
    _initPixelBuffer() {
        const {gridWidth, gridHeight} = this.config;
        const rcs = this._rcs;
        if (!this._pixelPathViable(gridWidth, gridHeight, rcs)) {
            this._pixelBuf = null;
            this._imageData = null;
            return;
        }
        const cw = gridWidth * rcs;
        const ch = gridHeight * rcs;
        const buf = new Uint8ClampedArray(cw * ch * 4);
        this._imageData = new ImageData(buf, cw, ch);
        this._pixelBuf = new Uint32Array(buf.buffer);
        // Precargar con el color muerto para que el primer dirty render sea correcto
        this._pixelBuf.fill(this._parseCssColor(this.colorDead));
    }

    /**
     * Parsea un color CSS a uint32 RGBA little-endian.
     * Formato en memoria: [R, G, B, 0xFF] → uint32 = 0xFF_BB_GG_RR
     *
     * Cachea por string para que los mismos colores (p.ej. paleta de Langton)
     * no se re-parseen en cada celda de cada frame.
     *
     * Soporta #rrggbb directamente; otros formatos CSS (hsl, rgb…) usan
     * un canvas 1×1 como intermediario.
     *
     * @param   {string|null} css
     * @returns {number} uint32 RGBA LE
     */
    _parseCssColor(css) {
        if (!css) return this._dead32 || 0xFF170F0F;

        let v = this._colorCache.get(css);
        if (v !== undefined) return v;

        let r, g, b;
        if (css[0] === '#' && css.length === 7) {
            r = parseInt(css.slice(1, 3), 16);
            g = parseInt(css.slice(3, 5), 16);
            b = parseInt(css.slice(5, 7), 16);
        } else {
            // Resolver formato no-hex (hsl, rgb, nombres…) vía canvas temporal
            const tc = document.createElement('canvas');
            tc.width = tc.height = 1;
            const tcx = tc.getContext('2d');
            tcx.fillStyle = css;
            tcx.fillRect(0, 0, 1, 1);
            [r, g, b] = tcx.getImageData(0, 0, 1, 1).data;
        }

        v = (0xFF000000 | (b << 16) | (g << 8) | r) >>> 0;
        this._colorCache.set(css, v);
        return v;
    }

    /**
     * Actualiza los 4 colores base pre-parseados.
     * Llamado al inicio de cada render pixel (coste: ~12 parseInt) para detectar
     * cambios del usuario sin necesitar setters en las propiedades de color.
     */
    _syncBaseColors32() {
        this._dead32 = this._parseCssColor(this.colorDead);
        this._alive32 = this._parseCssColor(this.colorAlive);
        this._born32 = this._parseCssColor(this.colorBorn);
        this._dying32 = this._parseCssColor(this.colorDying);
    }

    /**
     * Devuelve el color uint32 de una celda según estado y efecto de actividad.
     * Equivalente uint32 de _getCellColor().
     * @param {number}  cellIndex — índice plano column-major
     * @param {boolean} isAlive
     * @returns {number} uint32 RGBA LE
     */
    _getCellColor32(cellIndex, isAlive) {
        if (this._colorProvider) {
            const custom = this._colorProvider(cellIndex);
            if (custom) return this._parseCssColor(custom);
        }
        return this._baseColor32(cellIndex, isAlive);
    }

    /**
     * Color uint32 sin provider: vivo/muerto con efecto de actividad.
     * @param {number}  cellIndex — índice plano column-major
     * @param {boolean} isAlive
     * @returns {number} uint32 RGBA LE
     */
    _baseColor32(cellIndex, isAlive) {
        if (!this.config.showActivityEffect) {
            return isAlive ? this._alive32 : this._dead32;
        }
        const cooldown = this._activityCooldown;
        if (isAlive) {
            return this._activityAges[cellIndex] < cooldown ? this._born32 : this._alive32;
        }
        return this._dyingAges[cellIndex] < cooldown ? this._dying32 : this._dead32;
    }

    /**
     * Escribe el bloque de _rcs×_rcs píxeles de una celda en _pixelBuf.
     * El canvas es row-major: pixel(px, py) = buf[py * canvasWidth + px].
     * Las coordenadas son en resolución de render (_rcs), no de display.
     * @param {number} gx      — columna del grid
     * @param {number} gy      — fila del grid
     * @param {number} color32 — uint32 RGBA LE
     */
    _writeCellPixels(gx, gy, color32) {
        const gridWidth = this.config.gridWidth;
        const rcs = this._rcs;
        if (rcs === 1) {
            // Caso más frecuente: 1 píxel exacto por celda
            this._pixelBuf[gy * gridWidth + gx] = color32;
            return;
        }
        const cw = gridWidth * rcs;
        const px0 = gx * rcs;
        const py0 = gy * rcs;
        for (let r = 0; r < rcs; r++) {
            const rowBase = (py0 + r) * cw + px0;
            for (let c = 0; c < rcs; c++) {
                this._pixelBuf[rowBase + c] = color32;
            }
        }
    }

    /**
     * Render completo vía ImageData:
     *   1× TypedArray.fill  → fondo completo en O(N) puro WASM/SIMD del engine
     *   N× Uint32Array write → celdas coloreadas sin llamadas a Canvas API
     *   1× putImageData     → única transferencia al framebuffer
     *
     * Reemplaza la secuencia anterior de N× fillRect (N = gw × gh).
     */
    _forceFullRenderPixel() {
        this._syncBaseColors32();

        if (this._useWasm()) {
            // ── Path WASM: grid plano → WASM memory → pixels, 0 callbacks JS ──
            this._wasmR.syncGrid(this._getGridColumns());
            if (this.config.showActivityEffect) {
                this._wasmR.syncActivity(this._activityAges, this._dyingAges);
            }
            const usePalette = this._syncWasmPalette();
            this._wasmR.fillFull(
                this._dead32, this._alive32, this._born32, this._dying32,
                this.config.showActivityEffect, this._activityCooldown, usePalette
            );
            this.ctx.putImageData(this._imageData, 0, 0);
            return;
        }

        // ── Path JS (fallback: colorProvider sin fuente de estado o WASM no disponible) ───
        const {gridWidth, gridHeight} = this.config;
        const dead32 = this._dead32;

        this._pixelBuf.fill(dead32);

        const sp = this._resolveStatePalette();
        if (sp) {
            // Paleta por estado: lookup directo en columnas, sin callback por celda.
            const {cols, pal32} = sp;
            const gcols = this._getGridColumns ? this._getGridColumns() : null;
            const buf = this._pixelBuf;
            const rcs1 = this._rcs === 1;
            for (let x = 0; x < gridWidth; x++) {
                const sc = cols[x];
                const gc = gcols ? gcols[x] : null;
                const base = x * gridHeight;
                for (let y = 0; y < gridHeight; y++) {
                    let color32 = sc ? pal32[sc[y]] : 0;
                    if (!color32) {
                        color32 = this._baseColor32(base + y, gc ? gc[y] : this._getCell(x, y));
                        if (color32 === dead32) continue;
                    }
                    if (rcs1) buf[y * gridWidth + x] = color32;
                    else this._writeCellPixels(x, y, color32);
                }
            }
            this.ctx.putImageData(this._imageData, 0, 0);
            return;
        }

        for (let x = 0; x < gridWidth; x++) {
            for (let y = 0; y < gridHeight; y++) {
                const cellIndex = x * gridHeight + y;
                const isAlive = this._getCell(x, y);
                const color32 = this._getCellColor32(cellIndex, isAlive);
                if (color32 !== dead32) {
                    this._writeCellPixels(x, y, color32);
                }
            }
        }

        this.ctx.putImageData(this._imageData, 0, 0);
    }

    /**
     * Render diferencial vía ImageData con dirty bounding box.
     *
     * OPTIMIZACIÓN (fase A):
     * En lugar de subir todo el canvas con putImageData(imageData, 0, 0),
     * calcula el bounding box en píxeles de las celdas sucias y llama
     * putImageData(imageData, 0, 0, px, py, pw, ph) para transferir solo
     * la región modificada.
     *
     * Ejemplo: 500 celdas sucias en una zona 50×50 de un grid 1000×1000 →
     * transfiere 50×50×4 = 10KB en lugar de 1000×1000×4 = 4MB.
     *
     * El buffer persistente siempre contiene el estado completo; la API
     * dirty-rect solo controla cuántos bytes sube la GPU por frame.
     */
    _renderDirtyCellsPixel() {
        this._syncBaseColors32();

        const total = this.config.gridWidth * this.config.gridHeight;
        if (this._useWasm() && this._dirtyCells.size >= total * AppConfig.RENDER.WASM_DIRTY_MIN_FRACTION) {
            // ── Path WASM: dirty indices → WASM → pixels + dirty rect ─────────
            this._wasmR.syncGrid(this._getGridColumns());
            if (this.config.showActivityEffect) {
                this._wasmR.syncActivity(this._activityAges, this._dyingAges);
            }
            const usePalette = this._syncWasmPalette();
            const {px, py, pw, ph} = this._wasmR.fillDirty(
                this._dirtyCells.indices,
                this._dead32, this._alive32, this._born32, this._dying32,
                this.config.showActivityEffect, this._activityCooldown, usePalette
            );
            this.ctx.putImageData(this._imageData, 0, 0, px, py, pw, ph);
            return;
        }

        // ── Path JS con dirty bounding box (pocas celdas sucias o sin WASM) ──
        const gridHeight = this.config.gridHeight;
        const rcs = this._rcs;

        let minGx = Infinity, minGy = Infinity;
        let maxGx = -1, maxGy = -1;

        const sp = this._resolveStatePalette();
        const cols = sp ? sp.cols : null;
        const pal32 = sp ? sp.pal32 : null;
        const gcols = this._getGridColumns ? this._getGridColumns() : null;
        const dirty = this._dirtyCells.indices;

        for (let k = 0; k < dirty.length; k++) {
            const index = dirty[k];
            const x = (index / gridHeight) | 0;
            const y = index - x * gridHeight;
            let color32;
            if (sp) {
                const sc = cols[x];
                color32 = sc ? pal32[sc[y]] : 0;
                if (!color32) color32 = this._baseColor32(index, gcols ? gcols[x][y] : this._getCell(x, y));
            } else {
                color32 = this._getCellColor32(index, gcols ? gcols[x][y] : this._getCell(x, y));
            }
            this._writeCellPixels(x, y, color32);

            if (x < minGx) minGx = x;
            if (x > maxGx) maxGx = x;
            if (y < minGy) minGy = y;
            if (y > maxGy) maxGy = y;
        }

        const px = minGx * rcs;
        const py = minGy * rcs;
        const pw = (maxGx - minGx + 1) * rcs;
        const ph = (maxGy - minGy + 1) * rcs;
        this.ctx.putImageData(this._imageData, 0, 0, px, py, pw, ph);
    }

    // =========================================
    // RENDER INTERNO
    // =========================================

    /**
     * Render completo: fondo → celdas.
     * Las líneas de grilla las aporta el overlay DOM (no se drawImagean aquí).
     */
    _forceFullRender() {
        // Asegurar que el overlay esté construido antes del primer render completo
        if (!this._subtleGridCache) this._buildGridCache();

        if (this._pixelBuf) {
            this._forceFullRenderPixel();
            return;
        }

        // Path fillRect — cellSize > AppConfig.RENDER.PIXEL_PATH_MAX_CELL_SIZE (relleno plano con borde de 1px)
        this.ctx.fillStyle = '#0f172a';
        this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
        this._drawCells((x, y) => this._getCell(x, y));
    }

    /**
     * Render diferencial: sólo las celdas marcadas como sucias.
     *
     * OPTIMIZACIÓN CLAVE (v2):
     * Se divide en dos pasadas para minimizar cambios de estado del contexto
     * y eliminar completamente los drawImage de sub-imagen por celda.
     *
     * Pasada 1 — borrar con colorDead (un solo setState, N fillRect):
     *   Antes: clearRect + drawImage(subimagen) × N  → muy costoso
     *   Ahora: fillRect(colorDead) × N en batch       → muy barato
     *
     * Pasada 2 — dibujar contenido de celda:
     *   Igual que antes, pero sin la restauración de grilla previa.
     *
     * El overlay DOM permanece estático; sus líneas aparecen siempre encima
     * sin coste adicional por frame.
     */
    _renderDirtyCells() {
        // Asegurar overlay construido (lazy, sólo en el primer render post-toggle)
        if (!this._subtleGridCache) this._buildGridCache();

        if (this._pixelBuf) {
            this._renderDirtyCellsPixel();
            return;
        }

        // Path fillRect (fallback: _pixelBuf no disponible)
        const gridHeight = this.config.gridHeight;
        const rcs = this._rcs;

        const dirty = this._dirtyCells.indices;

        // ── Pasada 1: borrar todas las celdas sucias con colorDead ──────────
        this.ctx.fillStyle = this.colorDead;
        for (let k = 0; k < dirty.length; k++) {
            const index = dirty[k];
            const x = (index / gridHeight) | 0;
            const y = index % gridHeight;
            this.ctx.fillRect(x * rcs, y * rcs, rcs, rcs);
        }

        // ── Pasada 2: dibujar contenido de celda encima ─────────────────────
        for (let k = 0; k < dirty.length; k++) {
            const index = dirty[k];
            const x = (index / gridHeight) | 0;
            const y = index % gridHeight;
            this._renderCell(x, y);
        }
    }

    _renderCell(x, y) {
        const rcs = this._rcs;
        const cellIndex = x * this.config.gridHeight + y;
        const isAlive = this._getCell(x, y);

        if (rcs <= AppConfig.RENDER.PIXEL_PATH_MAX_CELL_SIZE) {
            this._renderSmallCell(x, y, cellIndex, isAlive);
        } else {
            this._renderLargeCell(x, y, cellIndex, isAlive);
        }
    }

    // =========================================
    // COLOR DE CELDA
    // =========================================

    _getCellColor(cellIndex, isAlive) {
        if (!this.config.showActivityEffect) return isAlive ? this.colorAlive : null;
        const cooldown = this._activityCooldown;
        if (isAlive) {
            return this._activityAges[cellIndex] < cooldown ? this.colorBorn : this.colorAlive;
        }
        return this._dyingAges[cellIndex] < cooldown ? this.colorDying : null;
    }

    _renderSmallCell(x, y, cellIndex, isAlive) {
        const customColor = this._colorProvider?.(cellIndex) ?? null;
        const actColor = customColor ?? this._getCellColor(cellIndex, isAlive);

        if (actColor) {
            const rcs = this._rcs;
            this.ctx.fillStyle = actColor;
            this.ctx.fillRect(x * rcs, y * rcs, rcs, rcs);
        }
        // Sin actColor: la pasada 1 ya limpió con colorDead; nada más que hacer
    }

    /**
     * Dibuja una celda grande (cellSize > AppConfig.RENDER.PIXEL_PATH_MAX_CELL_SIZE) con borde de 1px y relleno plano.
     *
     * No llama a clearRect: la pasada 1 de _renderDirtyCells ya llenó la celda
     * entera con colorDead, por lo que el borde de 1px queda automáticamente como
     * colorDead (el color del "vacío"), y sólo el interior necesita ser pintado.
     */
    _renderLargeCell(x, y, cellIndex, isAlive) {
        const cellSize = this.config.cellSize;
        const innerSize = cellSize - 2;
        const px = x * cellSize + 1;
        const py = y * cellSize + 1;

        if (this._colorProvider) {
            const customColor = this._colorProvider(cellIndex);
            if (customColor) {
                // Sin clearRect: la pasada 1 ya puso colorDead en toda la celda
                this.ctx.fillStyle = customColor;
                this.ctx.fillRect(px, py, innerSize, innerSize);
            }
            return;
        }

        if (isAlive) {
            // Sin clearRect: innecesario, pasada 1 ya borró
            this._drawSingleCell(x, y);
        } else {
            const dyingColor = this.config.showActivityEffect &&
            this._dyingAges[cellIndex] < this._activityCooldown
                ? this.colorDying : null;

            if (dyingColor) {
                // Sin clearRect: innecesario, pasada 1 ya borró
                this.ctx.fillStyle = dyingColor;
                this.ctx.fillRect(px, py, innerSize, innerSize);
            }
            // Sin dyingColor: celda muerta sin efecto → colorDead de pasada 1 es suficiente
        }
    }

    _drawSingleCell(x, y) {
        const cellSize = this.config.cellSize;
        const cellIndex = x * this.config.gridHeight + y;

        const customColor = this._colorProvider?.(cellIndex);
        const drawSize = Math.max(1, cellSize - (cellSize > 2 ? 2 : 1));
        const offset = cellSize > 2 ? 1 : 0;

        // Relleno plano: el color ya refleja el estado (born/alive) vía _getCellColor.
        this.ctx.fillStyle = customColor ?? this._getCellColor(cellIndex, true);
        this.ctx.fillRect(x * cellSize + offset, y * cellSize + offset, drawSize, drawSize);
    }

    // =========================================
    // GRILLA — OVERLAY DOM
    // =========================================

    /**
     * Crea el canvas overlay para las líneas de grilla si no existe,
     * y sincroniza su tamaño y posición con el canvas principal.
     *
     * El overlay se inserta inmediatamente después del canvas principal dentro
     * del container (#canvas-container, position:relative), con z-index:1 para
     * quedar encima de las celdas pero debajo de los overlays de patrón/influencia.
     * pointer-events:none garantiza que no interfiere con los eventos de mouse.
     *
     * IMPORTANTE: `background:transparent` en el cssText es imprescindible.
     * La regla global `canvas { background: #0f172a; }` de main.css se aplica
     * a cualquier <canvas> del DOM. Sin este override el overlay aparecería
     * como una capa opaca oscura que tapa completamente las celdas dibujadas
     * en el canvas principal.
     */
    _ensureGridOverlay() {
        const w = this.canvas.width;
        const h = this.canvas.height;

        if (!this._gridOverlay) {
            this._gridOverlay = document.createElement('canvas');
            // background:transparent sobreescribe la regla global
            //   canvas { background: #0f172a; }  (main.css)
            // que de lo contrario convertiría el overlay en un rectángulo opaco.
            // cursor:default evita heredar el crosshair del canvas principal
            // aunque pointer-events:none lo hace inerte.
            this._gridOverlay.style.cssText =
                'position:absolute;pointer-events:none;z-index:1;' +
                'image-rendering:pixelated;background:transparent;cursor:default;';
            // Insertar justo después del canvas principal para herencia de posición
            this.canvas.insertAdjacentElement('afterend', this._gridOverlay);
            this._gridOverlayCtx = this._gridOverlay.getContext('2d', {alpha: true});
        }

        // Sincronizar dimensiones en píxeles
        if (this._gridOverlay.width !== w || this._gridOverlay.height !== h) {
            this._gridOverlay.width = w;
            this._gridOverlay.height = h;
        }

        // Sincronizar tamaño CSS y posición relativa al container
        this._gridOverlay.style.width = (this.canvas.style.width || w + 'px');
        this._gridOverlay.style.height = (this.canvas.style.height || h + 'px');
        this._gridOverlay.style.left = this.canvas.offsetLeft + 'px';
        this._gridOverlay.style.top = this.canvas.offsetTop + 'px';
    }

    /**
     * Elimina el canvas overlay del DOM y libera referencias.
     * Llamado desde destroy() y cuando el renderer es reemplazado.
     */
    _destroyGridOverlay() {
        if (this._gridOverlay) {
            this._gridOverlay.remove();
            this._gridOverlay = null;
            this._gridOverlayCtx = null;
        }
    }

    /**
     * Construye (o reconstruye) el overlay de grilla.
     *
     * Combina dos capas según config:
     *   showGrid           → líneas menores en todas las posiciones (trazo tenue 10%)
     *   showGridHighlights → líneas mayores superpuestas (cada gridMajorInterval)
     *
     * Las líneas mayores usan opacidad 28% si la grilla menor está activa (contraste),
     * o 10% (igual que las menores) si se muestran solas.
     *
     * Después de construirse, el overlay permanece estático sin coste por frame.
     * _subtleGridCache actúa como flag boolean de validez del overlay.
     */
    _buildGridCache() {
        const {
            gridWidth, gridHeight, gridMajorInterval,
            showGrid, showGridHighlights
        } = this.config;
        // El overlay comparte la resolución de render del canvas principal y se
        // escala por CSS junto a él; las posiciones van en coordenadas _rcs.
        const rcs = this._rcs;

        // Sin grilla ni highlights: limpiar overlay si existe y salir
        if (!showGrid && !showGridHighlights) {
            if (this._gridOverlay) {
                this._gridOverlayCtx.clearRect(
                    0, 0, this._gridOverlay.width, this._gridOverlay.height
                );
            }
            this._subtleGridCache = null;
            return;
        }

        this._ensureGridOverlay();

        const ctx = this._gridOverlayCtx;
        const cw = this.canvas.width;
        const ch = this.canvas.height;
        const interval = gridMajorInterval || AppConfig.GRID.MAJOR_INTERVAL;

        ctx.clearRect(0, 0, cw, ch);

        const minorColor = 'rgba(255, 255, 255, 0.10)';
        const majorColor = showGrid ? 'rgba(255, 255, 255, 0.28)' : 'rgba(255, 255, 255, 0.10)';

        if (rcs <= 2) {
            // ── Pixel-perfect para resolución de render pequeña ──────────────
            if (showGrid) {
                ctx.fillStyle = minorColor;
                for (let x = 0; x <= gridWidth; x++) {
                    if (showGridHighlights && x % interval === 0) continue;
                    ctx.fillRect(x * rcs, 0, 1, ch);
                }
                for (let y = 0; y <= gridHeight; y++) {
                    if (showGridHighlights && y % interval === 0) continue;
                    ctx.fillRect(0, y * rcs, cw, 1);
                }
            }

            if (showGridHighlights) {
                ctx.fillStyle = majorColor;
                for (let x = 0; x <= gridWidth; x++) {
                    if (x % interval !== 0) continue;
                    ctx.fillRect(x * rcs, 0, 1, ch);
                }
                for (let y = 0; y <= gridHeight; y++) {
                    if (y % interval !== 0) continue;
                    ctx.fillRect(0, y * rcs, cw, 1);
                }
            }
        } else {
            // ── Stroke para resolución de render mayor (más exacto) ──────────
            ctx.lineWidth = 1;

            if (showGrid) {
                ctx.strokeStyle = minorColor;
                ctx.beginPath();
                for (let i = 0; i <= gridWidth; i++) {
                    if (showGridHighlights && i % interval === 0) continue;
                    const pos = i * rcs;
                    ctx.moveTo(pos, 0);
                    ctx.lineTo(pos, ch);
                }
                for (let j = 0; j <= gridHeight; j++) {
                    if (showGridHighlights && j % interval === 0) continue;
                    const pos = j * rcs;
                    ctx.moveTo(0, pos);
                    ctx.lineTo(cw, pos);
                }
                ctx.stroke();
            }

            if (showGridHighlights) {
                ctx.strokeStyle = majorColor;
                ctx.beginPath();
                for (let i = 0; i <= gridWidth; i++) {
                    if (i % interval !== 0) continue;
                    const pos = i * rcs;
                    ctx.moveTo(pos, 0);
                    ctx.lineTo(pos, ch);
                }
                for (let j = 0; j <= gridHeight; j++) {
                    if (j % interval !== 0) continue;
                    const pos = j * rcs;
                    ctx.moveTo(0, pos);
                    ctx.lineTo(cw, pos);
                }
                ctx.stroke();
            }
        }

        // Marcar overlay como válido (flag boolean — ya no guarda un canvas offscreen)
        this._subtleGridCache = true;
    }

    _drawCells(predicate) {
        const {gridWidth, gridHeight} = this.config;
        const rcs = this._rcs;
        for (let x = 0; x < gridWidth; x++) {
            for (let y = 0; y < gridHeight; y++) {
                const isAlive = predicate(x, y);
                const cellIndex = x * gridHeight + y;
                const customColor = this._colorProvider?.(cellIndex) ?? null;
                const color = customColor ?? this._getCellColor(cellIndex, isAlive);

                if (!color) continue;

                this.ctx.fillStyle = color;
                this.ctx.fillRect(x * rcs, y * rcs, rcs, rcs);
            }
        }
    }

    /**
     * Redimensiona el canvas principal y sincroniza el overlay DOM.
     * El overlay se invalida (_subtleGridCache = null) para forzar
     * reconstrucción en el siguiente render, lo que incluye una nueva
     * llamada a _ensureGridOverlay() que ajusta posición y tamaño.
     */
    _resizeCanvas() {
        if (!this.canvas) return;
        // Recalcular la resolución de render antes de dimensionar buffers/canvas.
        this._rcs = this._computeRenderCellSize();

        const {gridWidth, gridHeight, cellSize} = this.config;
        const rcs = this._rcs;

        // Resolución de rasterizado (px reales del canvas).
        const w = gridWidth * rcs;
        const h = gridHeight * rcs;
        this.canvas.width = w;
        this.canvas.height = h;

        // Tamaño de display (CSS): el navegador agranda el bitmap con
        // image-rendering:pixelated. Cuando rcs == cellSize no hay escalado.
        const dw = gridWidth * cellSize;
        const dh = gridHeight * cellSize;
        this.canvas.style.width = dw + 'px';
        this.canvas.style.height = dh + 'px';
        if (this.container) {
            this.container.style.width = (dw + 20) + 'px';
            this.container.style.height = (dh + 20) + 'px';
        }
        // Invalidar overlay: se reconstruirá (con nuevas dimensiones) en el próximo render
        this._subtleGridCache = null;
    }
}

export {GridRenderer};