import {AppConfig} from '../../utils/config.js';
import {eventBus, Events} from '../../infrastructure/event-bus.js';
import {TriangleGridManager} from '../triangle-grid-manager.js';
import {TriangleWorkerManager} from '../../infrastructure/workers/triangle-worker-manager.js';

/**
 * TriangleEngine - Motor de Autómatas Triangulares Elementales (ETA)
 * Versión con soporte de Web Worker para rendimiento
 *
 * Basado en la investigación de Paul Cousin:
 * "Triangular Automata: The 256 Elementary Cellular Automata of the 2D Plane" (2024)
 *
 * Vecindad: Siempre 3 vecinos (celdas que comparten arista) - ETA estándar
 */
class TriangleEngine {
    constructor(automaton) {
        this.automaton = automaton;
        this.isActive = false;
        this.gridManager = null;
        this.generation = 0;
        this.ruleNumber = 50;
        this.wrapEdges = true;

        this.destroboscope = false;
        this._twinRuleTable = new Uint8Array(8);

        this._ruleTable = new Uint8Array(8);
        // Celdas cambiadas del último paso, empaquetadas (q << 16) | r: vista sobre
        // _changedBuf (Uint32Array, una entrada por celda, sin tope)
        this._changedBuf = new Uint32Array(0);
        this._changedCells = this._changedBuf;
        this._newGrid = null;
        this._zeroCol = null;   // columna vacía: vecino fuera del borde sin wrap

        this.initialized = false;

        // Worker: gestionado por TriangleWorkerManager (composición)
        this._workerManager = null;
        this.useWorker = false;
        this.workerThreshold = AppConfig.WORKER.TRIANGLE_THRESHOLD;
        this._pendingStep = false;
    }

    activate(options = {}) {
        // Preservar las proporciones del grid rectangular:
        //   triWidth  = gridWidth  * 2  (cada celda rectangular mapea a 2 triángulos en X)
        //   triHeight = gridHeight      (1:1 en Y)
        // Para grids cuadrados esto equivale al comportamiento anterior (size*2 / size).
        const width = this.automaton.gridWidth * 2;
        const height = this.automaton.gridHeight;

        this.ruleNumber = options.rule ?? 50;
        this.wrapEdges = options.wrap ?? true;

        // Solo recrear grid si no existe o cambiaron dimensiones
        if (!this.gridManager || this.gridManager.width !== width || this.gridManager.height !== height) {
            this.gridManager = new TriangleGridManager(width, height);
            this._newGrid = Array.from({length: width}, () => new Uint8Array(height));
            this.initialized = false;
            this.isActive = true;
        } else if (!this.isActive) {
            // Reactivando después de desactivar
            this.isActive = true;
            this.initialized = false;
        }

        this._buildRuleTable();
        this._buildTwinRuleTable();
        this.generation = 0;

        // Crear/sincronizar el worker manager si corresponde
        const shouldUseWorker = this.useWorker &&
            (this.gridManager.width * this.gridManager.height >= this.workerThreshold * this.workerThreshold);

        if (shouldUseWorker) {
            if (!this._workerManager) {
                this._workerManager = new TriangleWorkerManager({
                    workerPath: 'scripts/infrastructure/workers/triangle-worker.js',
                    onResult: (raw) => this._onWorkerResult(raw),
                    onReady: () => console.debug('🔺 TriangleWorkerManager: listo'),
                    onError: () => {
                        console.warn('🔺 TriangleWorkerManager: error — usando modo síncrono');
                        this.useWorker = false;
                        this._workerManager?.destroy();
                        this._workerManager = null;
                    }
                });
                this._workerManager.init();
            }
            this._workerManager.sync(this.gridManager, this.ruleNumber, this.wrapEdges);
        } else if (this._workerManager) {
            // Ya no supera el umbral: liberar worker
            this._workerManager.destroy();
            this._workerManager = null;
        }

        return this;
    }

    _buildRuleTable() {
        const binary = (this.ruleNumber & 0xFF).toString(2).padStart(8, '0');
        for (let i = 0; i < 8; i++) {
            this._ruleTable[i] = binary[7 - i] === '1' ? 1 : 0;
        }
    }

    _buildTwinRuleTable() {
        // 1. Invertir bits del número de regla
        const inverted = (~this.ruleNumber) & 0xFF;
        // 2. Invertir orden de bits (reversa de 8 bits)
        let reversed = 0;
        for (let i = 0; i < 8; i++) {
            reversed = (reversed << 1) | ((inverted >> i) & 1);
        }
        // 3. Construir tabla del twin
        const binary = (reversed & 0xFF).toString(2).padStart(8, '0');
        for (let i = 0; i < 8; i++) {
            this._twinRuleTable[i] = binary[7 - i] === '1' ? 1 : 0;
        }
        this._twinRuleNumber = reversed & 0xFF;
    }

    /**
     * Redimensiona el grid triangular.
     *
     * La relación geométrica es fija: cada celda rectangular mapea a 2 triángulos
     * en X, y a 1 en Y.  Por eso:
     *   triWidth  = rectWidth  * 2
     *   triHeight = rectHeight
     *
     * @param {number} rectWidth  — ancho del grid rectangular de referencia
     * @param {number} [rectHeight=rectWidth] — alto del grid rectangular (cuadrado si se omite)
     */
    resize(rectWidth, rectHeight = rectWidth) {
        if (!this.isActive || !this.gridManager) return;

        const newWidth = rectWidth * 2;
        const newHeight = rectHeight;

        if (this.gridManager.width === newWidth && this.gridManager.height === newHeight) {
            return;
        }

        console.debug(`🔺 Triangle Engine resize: ${this.gridManager.width}×${this.gridManager.height} → ${newWidth}×${newHeight}`);

        // Copia anclada en la esquina superior izquierda.
        // Las celdas que caben en el nuevo tamaño se preservan exactamente;
        // las que quedan fuera se pierden. No se escala ni se desplaza el dibujo.
        const oldGrid = this.gridManager.grid;
        const oldWidth = this.gridManager.width;
        const oldHeight = this.gridManager.height;
        const copyW = Math.min(oldWidth, newWidth);
        const copyH = Math.min(oldHeight, newHeight);

        this.gridManager = new TriangleGridManager(newWidth, newHeight);
        this._newGrid = Array.from({length: newWidth}, () => new Uint8Array(newHeight));

        for (let q = 0; q < copyW; q++) {
            const srcCol = oldGrid[q];
            const dstCol = this.gridManager.grid[q];
            for (let r = 0; r < copyH; r++) {
                dstCol[r] = srcCol[r];
            }
        }

        // Notificar al renderer del nuevo gridManager.
        // NO se pasa cellSize: el renderer mantiene el suyo propio.
        // Cambiar zoom es responsabilidad exclusiva de setCellSize(), no de resize().
        if (this.automaton?.renderer?.setGridManager) {
            this.automaton.renderer.setGridManager(this.gridManager);
            this.automaton.renderer.resize(rectWidth);
        }

        // Sincronizar worker con nuevas dimensiones
        if (this._workerManager?.isReady) {
            this._workerManager.sync(this.gridManager, this.ruleNumber, this.wrapEdges);
        }

        // Sincronizar con grid principal
        this._syncToAutomaton();
    }

    // ========== WORKER RESULT HANDLER ==========

    /**
     * Callback invocado por TriangleWorkerManager cuando el worker completa un paso.
     * Deserializa los buffers, sincroniza el grid y dispara el render.
     *
     * @param {Object} raw
     * @param {Object}      raw.result               - {generation, hasChanges, changedCount}
     * @param {ArrayBuffer} raw.gridBuffer            - Grid plano serializado (Transferable)
     * @param {ArrayBuffer} raw.changedCellsBuffer    - Pares [q,r] de celdas modificadas
     */
    _onWorkerResult({result, gridBuffer, changedCellsBuffer}) {
        if (!this.isActive) return;

        // Deserializar grid
        if (gridBuffer) {
            const flatGrid = new Uint8Array(gridBuffer);
            const width = this.gridManager.width;
            const height = this.gridManager.height;

            for (let q = 0; q < width; q++) {
                const col = this.gridManager.grid[q];
                const offset = q * height;
                for (let r = 0; r < height; r++) {
                    col[r] = flatGrid[offset + r];
                }
            }
        }

        // Deserializar celdas modificadas — empaquetadas (q << 16) | r, el mismo
        // formato que _stepSync (renderers, _describeTriangleStep y sync lo esperan)
        let n = 0;
        if (changedCellsBuffer && result.changedCount > 0) {
            const arr = new Int32Array(changedCellsBuffer);
            const buf = this._ensureChangedBuf(this.gridManager.width, this.gridManager.height);
            for (let i = 0; i < result.changedCount; i++) {
                buf[n++] = (arr[i * 2] << 16) | arr[i * 2 + 1];
            }
        }
        this._changedCells = this._changedBuf.subarray(0, n);

        this.generation = result.generation;
        this._syncToAutomaton();

        if (this.automaton) {
            this.automaton.renderer.updateActivityAges(this._changedCells);
            this.automaton.render();

            const population = this.gridManager?.countPopulation() ?? 0;
            const totalCells = this.gridManager.width * this.gridManager.height;
            const density = (population / totalCells * 100).toFixed(1);
            eventBus.emit(Events.STATS_UPDATED, {generation: this.generation, population, density});
        }

        // Si hubo un paso pendiente mientras el worker estaba ocupado, ejecutarlo ahora
        if (this._pendingStep) {
            this._pendingStep = false;
            this.step();
        }
    }

    async step() {
        if (!this.isActive || !this.gridManager) return false;

        // Si el worker está procesando, encolar un paso pendiente
        if (this._workerManager?.isProcessing) {
            this._pendingStep = true;
            return true;
        }

        if (!this.initialized) {
            this._initializeFromAutomaton();
            this.initialized = true;

            // Warm-up del worker antes del primer paso offloaded
            if (this._workerManager) {
                const warmedUp = await this._workerManager.warmup();
                if (!warmedUp) {
                    console.warn('🔺 TriangleWorkerManager: warm-up fallido — modo síncrono');
                    this._workerManager.destroy();
                    this._workerManager = null;
                    this.useWorker = false;
                }
            }

            return true;
        }

        // Intentar offload al worker
        if (this._workerManager?.step()) {
            return true;
        }

        // Fallback: cálculo síncrono en el hilo principal
        return this._stepSync();
    }

    _stepSync() {
        const w = this.gridManager.width;
        const h = this.gridManager.height;
        const wrap = this.wrapEdges;
        this._ensureChangedBuf(w, h);

        const mainChanged = this._applyRule(this.gridManager.grid, this._newGrid, this._ruleTable, w, h, wrap);
        let changedCount = mainChanged;
        this._swapGrids(this._newGrid);
        this.generation++;

        // Destroboscopia: twin rule sobre el resultado principal → grid visible estable.
        // Las celdas cambiadas pasan a ser las del paso twin.
        if (this.destroboscope) {
            if (!this._twinGrid || this._twinGrid.length !== w || this._twinGrid[0]?.length !== h) {
                this._twinGrid = Array.from({length: w}, () => new Uint8Array(h));
            }
            changedCount = this._applyRule(this.gridManager.grid, this._twinGrid, this._twinRuleTable, w, h, wrap);
            this._swapGrids(this._twinGrid);
            this.generation++;
        }

        this._changedCells = this._changedBuf.subarray(0, changedCount);
        // Con destroboscopio la lista solo tiene los cambios del paso twin: las
        // celdas que cambiaron en el principal y quedaron así no figuran → resync completo
        if (this.destroboscope) this._syncAllToAutomaton();
        else this._syncChangedToAutomaton();

        if (this.automaton && changedCount > 0) {
            this.automaton.renderer.updateActivityAges?.(this._changedCells);
        }

        return mainChanged > 0;   // cambios del paso principal, no del twin
    }

    /**
     * Aplica `table` de src → dst y registra en _changedBuf las celdas que
     * cambian. Recorrido por columna (layout grid[q][r]) con las columnas vecinas
     * resueltas una vez por q; sin wrap, el vecino fuera del borde es _zeroCol.
     *   △ (q+r par): vecinos izquierda, derecha y abajo
     *   ▽ (q+r impar): arriba, izquierda y derecha
     * Índice de regla: estado·4 + suma de vecinos.
     * @returns {number} celdas cambiadas
     */
    _applyRule(src, dst, table, w, h, wrap) {
        if (!this._zeroCol || this._zeroCol.length !== h) this._zeroCol = new Uint8Array(h);
        const zero = this._zeroCol;
        const buf = this._changedBuf;
        const last = h - 1;
        let n = 0;

        for (let q = 0; q < w; q++) {
            const col = src[q];
            const out = dst[q];
            const left = q > 0 ? src[q - 1] : (wrap ? src[w - 1] : zero);
            const right = q < w - 1 ? src[q + 1] : (wrap ? src[0] : zero);
            const packed = q << 16;
            // Fila vecina vertical en los bordes: con wrap se envuelve, sin wrap no hay
            const upEdge = wrap ? col[last] : 0;
            const downEdge = wrap ? col[0] : 0;

            for (let r = 0; r < h; r++) {
                const cur = col[r];
                let sum = left[r] + right[r];
                if (((q + r) & 1) === 0) sum += r < last ? col[r + 1] : downEdge;   // △
                else sum += r > 0 ? col[r - 1] : upEdge;                           // ▽
                const next = table[(cur << 2) | sum];
                out[r] = next;
                if (next !== cur) buf[n++] = packed | r;
            }
        }
        return n;
    }

    /** Intercambia las columnas del grid visible con `other` (doble buffer). */
    _swapGrids(other) {
        const grid = this.gridManager.grid;
        for (let q = 0; q < grid.length; q++) {
            const tmp = grid[q];
            grid[q] = other[q];
            other[q] = tmp;
        }
    }

    /** Buffer de celdas cambiadas con capacidad para todo el grid. */
    _ensureChangedBuf(w, h) {
        if (this._changedBuf.length < w * h) this._changedBuf = new Uint32Array(w * h);
        return this._changedBuf;
    }

    /**
     * Refleja en automaton.grid (stats, edición) las celdas rectangulares que
     * cubren los triángulos cambiados. Cada celda rectangular (x, y) cubre los
     * triángulos (2x, y) y (2x+1, y): está viva si lo están ambos (mayoría
     * estricta de 2). Con muchos cambios conviene un recorrido completo por
     * columna (lecturas secuenciales) en lugar de un acceso disperso por celda;
     * el resultado es el mismo. Con otras proporciones (transitorias durante un
     * resize) se re-muestrea completo.
     */
    _syncChangedToAutomaton() {
        const autoW = this.automaton.gridWidth;
        const autoH = this.automaton.gridHeight;
        const triGrid = this.gridManager.grid;
        if (!this._isDoubleWidth()) {
            this._syncToAutomaton();
            return;
        }

        const autoGrid = this.automaton.grid;
        const renderer = this.automaton.renderer;
        const changed = this._changedCells;

        if (changed.length > autoW * autoH * 0.25) {
            this._syncAllToAutomaton();
            return;
        }

        for (let i = 0; i < changed.length; i++) {
            const p = changed[i];
            const x = p >>> 17;          // q >> 1
            const y = p & 0xFFFF;
            const q0 = x << 1;
            const state = triGrid[q0][y] & triGrid[q0 + 1][y];
            if (autoGrid[x][y] !== state) {
                autoGrid[x][y] = state;
                renderer.markDirty(x, y);
            }
        }
    }

    /** true si cada celda rectangular cubre exactamente 2 triángulos (el caso normal). */
    _isDoubleWidth() {
        return this.gridManager.width === this.automaton.gridWidth * 2
            && this.gridManager.height === this.automaton.gridHeight;
    }

    /** Sincroniza todo automaton.grid con la regla de _syncChangedToAutomaton. */
    _syncAllToAutomaton() {
        if (!this._isDoubleWidth()) {
            this._syncToAutomaton();
            return;
        }
        const autoW = this.automaton.gridWidth;
        const autoH = this.automaton.gridHeight;
        const triGrid = this.gridManager.grid;
        const autoGrid = this.automaton.grid;
        const renderer = this.automaton.renderer;
        for (let x = 0; x < autoW; x++) {
            const c0 = triGrid[x << 1];
            const c1 = triGrid[(x << 1) + 1];
            const col = autoGrid[x];
            for (let y = 0; y < autoH; y++) {
                const state = c0[y] & c1[y];
                if (col[y] !== state) {
                    col[y] = state;
                    renderer.markDirty(x, y);
                }
            }
        }
    }

    _initializeFromAutomaton() {
        const autoW = this.automaton.gridWidth;
        const autoH = this.automaton.gridHeight;
        const centerQ = Math.floor(this.gridManager.width / 2);
        const centerR = Math.floor(this.gridManager.height / 2);
        const autoGrid = this.automaton.grid;

        // Offset para centrar el grid rectangular en el triangular
        const halfW = autoW >> 1;
        const halfH = autoH >> 1;

        for (let x = 0; x < autoW; x++) {
            for (let y = 0; y < autoH; y++) {
                if (autoGrid[x][y]) {
                    const tq = centerQ + x - halfW;
                    const tr = centerR + y - halfH;
                    if (this.gridManager.isValid(tq, tr)) {
                        this.gridManager.grid[tq][tr] = 1;
                    }
                }
            }
        }

        this._syncToAutomaton();
    }

    _syncToAutomaton() {
        // Mapeo: samplear el grid triangular al rectangular
        const autoW = this.automaton.gridWidth;
        const autoH = this.automaton.gridHeight;
        const triGrid = this.gridManager.grid;
        const autoGrid = this.automaton.grid;

        const scaleX = this.gridManager.width / autoW;
        const scaleY = this.gridManager.height / autoH;

        for (let x = 0; x < autoW; x++) {
            const tq = Math.floor(x * scaleX);
            if (tq >= this.gridManager.width) continue;

            const triCol = triGrid[tq];

            for (let y = 0; y < autoH; y++) {
                const tr = Math.floor(y * scaleY);
                if (tr >= this.gridManager.height) continue;

                const isAlive = triCol[tr] === 1;

                if (autoGrid[x][y] !== (isAlive ? 1 : 0)) {
                    autoGrid[x][y] = isAlive ? 1 : 0;
                    this.automaton.renderer.markDirty(x, y);
                }
            }
        }
    }

    getChangedCells() {
        return this._changedCells;
    }

    getInfo() {
        return {
            active: this.isActive,
            generation: this.generation,
            rule: this.ruleNumber,
            destroboscope: this.destroboscope,
            population: this.gridManager?.countPopulation() ?? 0,
            useWorker: this.useWorker,
            workerReady: this._workerManager?.isReady ?? false
        };
    }

    /**
     * @param {boolean} clearGrid - Si true, limpia el grid. Default false para cambios de config.
     */
    reset(clearGrid = false) {
        this.initialized = false;
        this.generation = 0;
        this._changedCells = this._changedBuf.subarray(0, 0);

        if (clearGrid && this.gridManager) {
            this.gridManager.clear();
        }

        if (this._workerManager?.isReady) {
            this._workerManager.sync(this.gridManager, this.ruleNumber, this.wrapEdges);
        }

        console.debug('🔺 Triangle Engine reset');
    }

    clear() {
        if (!this.gridManager) return;

        // Limpiar todas las columnas
        for (let q = 0; q < this.gridManager.width; q++) {
            this.gridManager.grid[q].fill(0);
        }

        // Resetear estado
        this.generation = 0;
        this._changedCells = this._changedBuf.subarray(0, 0);
        this.initialized = false;

        if (this._workerManager?.isReady) {
            this._workerManager.sync(this.gridManager, this.ruleNumber, this.wrapEdges);
        }

        console.debug('🔺 TriangleEngine: Grid limpiado');
    }

    deactivate() {
        this._workerManager?.destroy();
        this._workerManager = null;
        this._pendingStep = false;

        this.isActive = false;
        this.gridManager = null;
        this._newGrid = null;
        console.debug('🔺 Triangle Engine desactivado');
    }
}

export {TriangleEngine};