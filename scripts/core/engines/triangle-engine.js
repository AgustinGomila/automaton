import {TriangleGridManager} from '../triangle-grid-manager.js';
import {TriangleStepWasm} from './triangle-step-wasm.js';
import {AppConfig} from '../../utils/config.js';

/**
 * TriangleEngine - Motor de Autómatas Triangulares Elementales (ETA)
 * El paso corre en el hilo principal (_stepSync), en el batch de modos especiales:
 * en WebAssembly SIMD (TriangleStepWasm, con los grids sobre su memoria) o, sin
 * soporte, en JS (_applyRuleJs).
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
        // Celdas cambiadas del último paso, empaquetadas (q << 16) | r con el bit 31
        // en 1 si la celda nació, cuando _changesHaveBornBit (q < 32768; leer q como
        // (p >>> 16) & 0x7FFF): vista sobre
        // _changedBuf (Uint32Array, una entrada por celda, sin tope)
        this._changedBuf = new Uint32Array(0);
        this._changedCells = this._changedBuf;
        this._newGrid = null;
        this._twinGrid = null;
        this._zeroCol = null;   // columna vacía: vecino fuera del borde sin wrap (JS)
        this._wasm = null;      // TriangleStepWasm del tamaño actual, o null sin soporte
        // Hubo pasos desde la última syncBatch(): automaton.grid está desactualizado
        this._rectStale = false;
        // Pedir al kernel WASM el bit de nacimiento (bit 31 de cada cambio) en el
        // próximo paso. Solo lo usa el efecto de actividad, que se pausa con más de
        // ACTIVITY_MAX_CHANGE_FRACTION de cambios: se predice con el paso anterior,
        // porque con muchos cambios el bit cuesta ~10% del paso.
        this._wantBornBit = true;
        // La lista de cambios del último paso trae el bit de nacimiento
        this._changesHaveBornBit = false;

        this.initialized = false;

    }

    /**
     * Crea el gridManager y los buffers del paso para w×h: sobre la memoria de
     * TriangleStepWasm si está disponible, o como columnas JS.
     */
    _allocGrids(w, h) {
        this._wasm = TriangleStepWasm.create(w, h);
        if (this._wasm) {
            const [grid, next, twin] = this._wasm.grids;
            this.gridManager = new TriangleGridManager(w, h, grid);
            this._newGrid = next;
            this._twinGrid = twin;
            this._changedBuf = this._wasm.changed;
        } else {
            this.gridManager = new TriangleGridManager(w, h);
            this._newGrid = Array.from({length: w}, () => new Uint8Array(h));
            this._twinGrid = null;   // se crea al activar el destroboscopio
        }
        this._changedCells = this._changedBuf.subarray(0, 0);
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
            this._allocGrids(width, height);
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

        // oldGrid sigue siendo válido: cada tamaño tiene su propia memoria WASM
        this._allocGrids(newWidth, newHeight);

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

        // Sincronizar con grid principal
        this._syncToAutomaton();
    }

    step() {
        if (!this.isActive || !this.gridManager) return false;

        if (!this.initialized) {
            this._initializeFromAutomaton();
            this.initialized = true;
            return true;
        }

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
        // automaton.grid se sincroniza una vez por lote (syncBatch), no por paso
        this._rectStale = true;

        this._wantBornBit = changedCount <= w * h * AppConfig.RENDER.ACTIVITY_MAX_CHANGE_FRACTION;

        if (this.automaton && changedCount > 0) {
            this.automaton.renderer.updateActivityAges?.(this._changedCells, this._changesHaveBornBit);
        }

        return mainChanged > 0;   // cambios del paso principal, no del twin
    }

    /**
     * Aplica `table` de src → dst y registra en _changedBuf las celdas que
     * cambian: en WASM si ambos grids están en su memoria, si no en JS.
     *   △ (q+r par): vecinos izquierda, derecha y abajo
     *   ▽ (q+r impar): arriba, izquierda y derecha
     * Índice de regla: estado·4 + suma de vecinos.
     * Deja en _changesHaveBornBit si la lista trae el bit de nacimiento: el JS
     * siempre; el WASM, si _wantBornBit.
     * @returns {number} celdas cambiadas
     */
    _applyRule(src, dst, table, w, h, wrap) {
        const wasm = this._wasm;
        if (wasm && wasm.height === h && wasm.owns(src) && wasm.owns(dst) && this._changedBuf === wasm.changed) {
            this._changesHaveBornBit = this._wantBornBit;
            return wasm.step(src, dst, table, wrap, this._wantBornBit);
        }
        this._changesHaveBornBit = true;
        return this._applyRuleJs(src, dst, table, w, h, wrap);
    }

    /**
     * Paso en JS (sin WebAssembly SIMD). Recorrido por columna (layout grid[q][r])
     * con las columnas vecinas resueltas una vez por q; sin wrap, el vecino fuera
     * del borde es _zeroCol. Mismo resultado y misma lista de cambios que el WASM
     * (orden y bit 31 de nacimiento, que el JS emite siempre).
     * @returns {number} celdas cambiadas
     */
    _applyRuleJs(src, dst, table, w, h, wrap) {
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
                if (next !== cur) buf[n++] = packed | r | (next << 31);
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
     * Cierra un lote de pasos (una vez por frame): refleja el grid triangular en
     * automaton.grid y cuenta la población (triángulos vivos) en la misma pasada.
     * Durante el lote nadie lee automaton.grid —límites y stats usan el grid
     * triangular—, así que sincronizar por paso era trabajo descartado.
     *
     * Cada celda rectangular (x, y) cubre los triángulos (2x, y) y (2x+1, y):
     * está viva si lo están ambos (mayoría estricta de 2). Escritura sin
     * comparar ni markDirty: los renderers de Triangle repintan completo y no
     * usan marcas. Con otras proporciones (transitorias durante un resize) se
     * re-muestrea con _syncToAutomaton.
     * @returns {number|null} población, o null si no hubo pasos desde la última sync
     */
    syncBatch() {
        if (!this._rectStale || !this.gridManager) return null;
        this._rectStale = false;
        if (!this._isDoubleWidth()) {
            this._syncToAutomaton();
            return this.gridManager.countPopulation();
        }
        const autoW = this.automaton.gridWidth;
        const autoH = this.automaton.gridHeight;
        const triGrid = this.gridManager.grid;
        const autoGrid = this.automaton.grid;
        let population = 0;
        for (let x = 0; x < autoW; x++) {
            const c0 = triGrid[x << 1];
            const c1 = triGrid[(x << 1) + 1];
            const col = autoGrid[x];
            for (let y = 0; y < autoH; y++) {
                const a = c0[y], b = c1[y];   // 0 o 1
                col[y] = a & b;
                population += a + b;
            }
        }
        return population;
    }

    /** true si cada celda rectangular cubre exactamente 2 triángulos (el caso normal). */
    _isDoubleWidth() {
        return this.gridManager.width === this.automaton.gridWidth * 2
            && this.gridManager.height === this.automaton.gridHeight;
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
            population: this.gridManager?.countPopulation() ?? 0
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

        console.debug('🔺 TriangleEngine: Grid limpiado');
    }

    deactivate() {
        this.isActive = false;
        this.gridManager = null;
        this._newGrid = null;
        this._twinGrid = null;
        this._wasm = null;
        console.debug('🔺 Triangle Engine desactivado');
    }
}

export {TriangleEngine};