import {AppConfig} from '../utils/config.js';
import {HexGridManager} from '../core/hex-grid-manager.js';

/**
 * HexRenderer — Renderer Canvas 2D para grids hexagonales (pointy-top, odd-r).
 *
 * Estrategia de render:
 *   - Full render cuando la fracción de celdas sucias supera el 30%.
 *   - Dirty render para actualizaciones parciales — redibuja solo las celdas cambiadas.
 *   - Path2D cacheado por cellSize — reconstruido solo al cambiar el zoom.
 *
 * Efecto de actividad (showActivityEffect):
 *   born  (0→1): colorBorn   durante ACTIVITY_COOLDOWN generaciones
 *   alive (1→1): colorAlive
 *   dying (1→0): colorDying  durante ACTIVITY_COOLDOWN generaciones
 *   Lógica idéntica a GridRenderer.updateActivityAges.
 *
 * Dirty render — fix de artefactos de borde:
 *   _renderFull blita el grid overlay (drawImage). Sus líneas se extienden
 *   mitad adentro / mitad afuera de cada celda. Al rellenar una celda muerta
 *   en dirty render, el fill cubre solo el interior y deja visible la mitad
 *   exterior del trazo. Fix: strokear siempre con colorDead primero para
 *   borrar ese artefacto, luego strokear con colorGrid si la grilla está activa.
 *
 * Grilla — offscreen canvas (sin DOM), O(cols+rows) líneas:
 *   3 familias de líneas intermitentes (dash=size, gap=2×size):
 *     A) Verticales  x = n×halfW
 *     B) Diagonal ↘  x − y√3 = n×halfW  (n impar)
 *     C) Diagonal ↗  x + y√3 = n×halfW  (n impar)
 *
 * Geometría (pointy-top, radio = size):
 *   w     = size × √3,  stepV = size × 1.5,  offset_impar = w/2
 *   canvasW = cols × w + w/2,  canvasH = rows × stepV + size × 0.5
 */
class HexRenderer {

    /**
     * @param {Object}  options
     * @param {HTMLCanvasElement} options.canvas
     * @param {HTMLElement|null}  options.container
     * @param {number}  options.cellSize
     * @param {boolean} [options.showGrid]
     * @param {boolean} [options.showActivityEffect]
     * @param {string}  [options.colorAlive]
     * @param {string}  [options.colorDead]
     * @param {string}  [options.colorGrid]
     * @param {string}  [options.colorBorn]
     * @param {string}  [options.colorDying]
     */
    constructor(options) {
        this.canvas = options.canvas;
        this.ctx = this.canvas.getContext('2d', {alpha: false});
        this.container = options.container;
        this.cellSize = options.cellSize || 8;

        this.showGrid = options.showGrid !== false;
        this.showActivityEffect = options.showActivityEffect !== false;

        this.colorAlive = options.colorAlive || AppConfig.RENDER.COLOR_ALIVE;
        this.colorDead = options.colorDead || '#0f172a';
        this.colorGrid = options.colorGrid || 'rgba(255,255,255,0.08)';
        this.colorBorn = options.colorBorn || AppConfig.RENDER.COLOR_BORN;
        this.colorDying = options.colorDying || AppConfig.RENDER.COLOR_DYING;

        this.gridManager = null;
        this._isFirstRender = true;

        // Actividad — mismo esquema que GridRenderer: listas densas de celdas
        // enfriando + flags de pertenencia (ver GridRenderer._initActivityBuffers)
        this._activityCooldown = AppConfig.RENDER.ACTIVITY_COOLDOWN;
        this._activityAges = null;   // Uint8Array — edad de nacimiento
        this._dyingAges = null;   // Uint8Array — edad de muerte
        this._inCooling = null;   // Uint8Array — flag: está en _coolingList
        this._inDying = null;
        this._coolingList = new Uint32Array(1024);
        this._dyingList = new Uint32Array(1024);
        this._coolingLen = 0;
        this._dyingLen = 0;

        // Geometría cacheada
        this._hexPath = null;
        this._cachedSize = 0;
        this._vx = null;   // Float64Array[6] — offsets X de vértices
        this._vy = null;   // Float64Array[6] — offsets Y de vértices
        this._geom = null;

        // Offscreen canvas de grilla
        this._gridOffscreen = null;
        this._gridOffscreenCtx = null;
        this._gridDirty = true;
    }

    // ─── API pública ──────────────────────────────────────────────────────

    setGridManager(gm) {
        this.gridManager = gm;
        this._rebuildPath();
        this._resizeCanvas();
        this._allocActivityArrays();
        this._gridDirty = true;
        this._isFirstRender = true;
        this.markAllDirty();
    }

    resize(gw, gh, cellSize) {
        if (cellSize !== undefined) this.cellSize = cellSize;
        this._rebuildPath();
        if (this.gridManager) {
            this._resizeCanvas();
            this._allocActivityArrays();
            this._gridDirty = true;
            this._isFirstRender = true;
            this.markAllDirty();
        }
    }

    /**
     * No-op: HexRenderer repinta siempre completo (ver render()), así que no
     * registra celdas sucias. markAllDirty/markDirty/markDirtyIndex se
     * conservan por ser la API común de renderers que usan automaton y motores.
     */
    markAllDirty() {
    }

    /** No-op: ver markAllDirty. */
    markDirty(col, row) {
    }

    getConfig(key) {
        if (key === 'showGrid') return this.showGrid;
        if (key === 'showActivityEffect') return this.showActivityEffect;
        return false;
    }

    setConfig(key, value) {
        if (key === 'showGrid') {
            this.showGrid = value;
            this._gridDirty = true;
            this._isFirstRender = true;
        } else if (key === 'showActivityEffect') {
            this.showActivityEffect = value;
            if (!value) this.resetActivity();
            this._isFirstRender = true;
        }
    }

    /**
     * Avanza contadores de actividad para celdas que cambiaron de estado.
     * Recibe índices empaquetados (col << 16) | row desde HexEngine.
     */
    updateActivityAges(changedCells) {
        if (!this.gridManager || !this._activityAges || !changedCells?.length) return;

        const cooldown = this._activityCooldown;
        const rows = this.gridManager.height;
        const total = this.gridManager.width * rows;
        const grid = this.gridManager.grid;

        // Si más del 20% del grid cambió, el tracking de actividad es costoso
        // (~18 ms/paso en 1600×850) y visualmente poco significativo: el efecto
        // se pausa este frame y las celdas que enfriaban vuelven a su color base.
        if (changedCells.length > total * 0.2) {
            this._dropActivityLists();
            return;
        }

        const ages = this._activityAges;
        const dAges = this._dyingAges;
        const inCooling = this._inCooling;
        const inDying = this._inDying;
        let cooling = this._coolingList, coolingLen = this._coolingLen;
        let dying = this._dyingList, dyingLen = this._dyingLen;

        for (let i = 0; i < changedCells.length; i++) {
            const p = changedCells[i];
            const x = p >>> 16;
            const y = p & 0xFFFF;
            const idx = x * rows + y;
            if (grid[x]?.[y]) {
                ages[idx] = 0;
                dAges[idx] = cooldown;     // su entrada en _dyingList queda obsoleta
                if (!inCooling[idx]) {
                    if (coolingLen === cooling.length) cooling = this._coolingList = HexRenderer._growList(cooling);
                    cooling[coolingLen++] = idx;
                    inCooling[idx] = 1;
                }
            } else {
                dAges[idx] = 0;
                ages[idx] = cooldown;      // su entrada en _coolingList queda obsoleta
                if (!inDying[idx]) {
                    if (dyingLen === dying.length) dying = this._dyingList = HexRenderer._growList(dying);
                    dying[dyingLen++] = idx;
                    inDying[idx] = 1;
                }
            }
        }

        // Avanzar cooldown de nacimientos (compactando la lista in-place).
        // Sin marcar dirty al expirar: render() siempre repinta completo.
        let w = 0;
        for (let r = 0; r < coolingLen; r++) {
            const idx = cooling[r];
            const age = ages[idx];
            if (age >= cooldown) {         // obsoleta: murió antes de expirar
                inCooling[idx] = 0;
                continue;
            }
            ages[idx] = age + 1;
            if (age + 1 >= cooldown) {
                inCooling[idx] = 0;
                continue;
            }
            cooling[w++] = idx;
        }
        this._coolingLen = w;

        // Avanzar cooldown de muertes
        w = 0;
        for (let r = 0; r < dyingLen; r++) {
            const idx = dying[r];
            const age = dAges[idx];
            if (age >= cooldown) {         // obsoleta: renació antes de expirar
                inDying[idx] = 0;
                continue;
            }
            dAges[idx] = age + 1;
            if (age + 1 >= cooldown) {
                inDying[idx] = 0;
                continue;
            }
            dying[w++] = idx;
        }
        this._dyingLen = w;
    }

    /**
     * Vacía las listas de actividad en O(lista) devolviendo sus celdas a la
     * edad `cooldown` (sin efecto). Vaciarlas sin restaurar las edades dejaba
     * esas celdas con edad < cooldown que ya nunca avanzaba: color born/dying
     * fijo hasta que la celda volviera a cambiar.
     */
    _dropActivityLists() {
        const cooldown = this._activityCooldown;
        for (let i = 0; i < this._coolingLen; i++) {
            const idx = this._coolingList[i];
            this._activityAges[idx] = cooldown;
            this._inCooling[idx] = 0;
        }
        for (let i = 0; i < this._dyingLen; i++) {
            const idx = this._dyingList[i];
            this._dyingAges[idx] = cooldown;
            this._inDying[idx] = 0;
        }
        this._coolingLen = 0;
        this._dyingLen = 0;
    }

    /** Duplica la capacidad de una lista de actividad conservando su contenido. */
    static _growList(list) {
        const grown = new Uint32Array(list.length * 2);
        grown.set(list);
        return grown;
    }

    resetActivity() {
        if (this._activityAges) this._activityAges.fill(this._activityCooldown);
        if (this._dyingAges) this._dyingAges.fill(this._activityCooldown);
        if (this._inCooling) this._dropActivityLists();
        this.markAllDirty();
    }

    render(options = {}) {
        if (!this.gridManager) return;
        if (!this._geom || !this._hexPath) this._rebuildPath();
        if (!this._geom) return;

        // HexRenderer siempre usa _renderFull: el dirty render produce artefactos
        // de borde porque el stroke del hexágono no coincide con las líneas reales
        // de la grilla (intermitentes, no contornos hexagonales completos).
        // _renderFull con offscreen blit es suficientemente eficiente.
        this._renderFull();
        this._isFirstRender = false;
    }

    // ─── Render ───────────────────────────────────────────────────────────

    _renderFull() {
        if (!this.ctx || !this._geom) return;

        const ctx = this.ctx;
        const {w, stepV, halfW} = this._geom;
        const rows = this.gridManager.height;
        const cols = this.gridManager.width;
        const grid = this.gridManager.grid;

        // 1. Fondo
        ctx.fillStyle = this.colorDead;
        ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

        // 2. Celdas agrupadas por color: un Path2D por color (vivas, recién
        //    nacidas, moribundas) y un fill() por path. Antes era beginPath +
        //    fill + cambio de fillStyle por celda: cientos de miles de fills por
        //    frame en pantalla completa (render ~19–26 ms vs. step ~2.4 ms).
        //    Los hexágonos no se solapan, así que el orden de pintado no importa.
        const act = this.showActivityEffect;
        const cooldown = this._activityCooldown;
        const ages = this._activityAges;
        const dAges = this._dyingAges;
        const vx = this._vx, vy = this._vy;
        const size = this._geom.size;
        const pAlive = new Path2D();
        const pBorn = act ? new Path2D() : null;
        const pDying = act ? new Path2D() : null;

        for (let c = 0; c < cols; c++) {
            const col = grid[c];
            const base = c * rows;
            const x0 = c * w + halfW;
            for (let r = 0; r < rows; r++) {
                let p;
                if (col[r]) p = act && ages[base + r] < cooldown ? pBorn : pAlive;
                else if (act && dAges[base + r] < cooldown) p = pDying;
                else continue;

                const cx = (r & 1) ? x0 + halfW : x0;
                const cy = r * stepV + size;
                p.moveTo(cx + vx[0], cy + vy[0]);
                p.lineTo(cx + vx[1], cy + vy[1]);
                p.lineTo(cx + vx[2], cy + vy[2]);
                p.lineTo(cx + vx[3], cy + vy[3]);
                p.lineTo(cx + vx[4], cy + vy[4]);
                p.lineTo(cx + vx[5], cy + vy[5]);
                p.closePath();
            }
        }

        ctx.fillStyle = this.colorAlive;
        ctx.fill(pAlive);
        if (act) {
            ctx.fillStyle = this.colorBorn;
            ctx.fill(pBorn);
            ctx.fillStyle = this.colorDying;
            ctx.fill(pDying);
        }

        // 3. Grilla — blit del offscreen, O(1) por frame
        if (this.showGrid) {
            if (this._gridDirty) this._buildGridOffscreen();
            if (this._gridOffscreen) ctx.drawImage(this._gridOffscreen, 0, 0);
        }
    }

    // ─── Offscreen canvas de grilla ───────────────────────────────────────

    /**
     * Construye el offscreen canvas con 3 familias de líneas intermitentes.
     *
     * setLineDash([size, 2×size]), LDO=0 garantizado porque t_v1 = 2×r×stepV
     * siempre es múltiplo del período 3×size.
     * Canvas recorta automáticamente → moveTo siempre en y=0, sin clipping manual.
     *
     * Coste de construcción: O(cols + rows). Coste por frame: O(1) via drawImage.
     */
    _buildGridOffscreen() {
        if (!this.gridManager || !this._geom) return;

        const cw = this.canvas.width;
        const ch = this.canvas.height;

        if (!this._gridOffscreen) {
            this._gridOffscreen = document.createElement('canvas');
            this._gridOffscreenCtx = this._gridOffscreen.getContext('2d', {alpha: true});
        }
        if (this._gridOffscreen.width !== cw || this._gridOffscreen.height !== ch) {
            this._gridOffscreen.width = cw;
            this._gridOffscreen.height = ch;
        }

        const octx = this._gridOffscreenCtx;
        octx.clearRect(0, 0, cw, ch);

        if (!this.showGrid) {
            this._gridDirty = false;
            return;
        }

        const {halfW, size} = this._geom;
        const SQRT3 = Math.sqrt(3);

        octx.strokeStyle = this.colorGrid;
        octx.lineWidth = 0.6;
        octx.setLineDash([size, 2 * size]);
        octx.lineDashOffset = 0;

        // ── Familia A: verticales x = n×halfW ────────────────────────────
        octx.beginPath();
        const nMaxA = Math.ceil(cw / halfW) + 1;
        for (let n = 0; n <= nMaxA; n++) {
            const x = n * halfW;
            const yStart = (n & 1) ? 2 * size : size * 0.5;
            octx.moveTo(x, yStart);
            octx.lineTo(x, ch);
        }
        octx.stroke();

        // ── Familia B: diagonales ↘ (slope +1/√3) ────────────────────────
        {
            const nMin = Math.ceil(-ch * SQRT3 / halfW);
            const nMax = Math.floor(cw / halfW);
            const nStart = (nMin & 1) ? nMin : nMin + 1;
            octx.beginPath();
            for (let n = nStart; n <= nMax; n += 2) {
                octx.moveTo(n * halfW, 0);
                octx.lineTo(n * halfW + ch * SQRT3, ch);
            }
            octx.stroke();
        }

        // ── Familia C: diagonales ↗ (slope −1/√3) ────────────────────────
        {
            const nMin = 1;
            const nMax = Math.ceil((cw + ch * SQRT3) / halfW);
            const nStart = (nMin & 1) ? nMin : nMin + 1;
            octx.beginPath();
            for (let n = nStart; n <= nMax; n += 2) {
                octx.moveTo(n * halfW, 0);
                octx.lineTo(n * halfW - ch * SQRT3, ch);
            }
            octx.stroke();
        }

        octx.setLineDash([]);
        this._gridDirty = false;
    }

    // ─── Geometría y canvas ───────────────────────────────────────────────

    _rebuildPath() {
        if (this.cellSize === this._cachedSize && this._geom) return;

        const size = this.cellSize;
        const verts = HexGridManager.hexVertices(size);

        const path = new Path2D();
        path.moveTo(verts[0][0], verts[0][1]);
        for (let i = 1; i < 6; i++) path.lineTo(verts[i][0], verts[i][1]);
        path.closePath();
        this._hexPath = path;

        this._vx = new Float64Array(verts.map(v => v[0]));
        this._vy = new Float64Array(verts.map(v => v[1]));

        this._cachedSize = size;
        this._geom = {size, w: size * Math.sqrt(3), stepV: size * 1.5, halfW: size * Math.sqrt(3) / 2};
        this._gridDirty = true;
    }

    _resizeCanvas() {
        if (!this.gridManager || !this._geom) return;

        const {w, stepV, size} = this._geom;
        const cols = this.gridManager.width;
        const rows = this.gridManager.height;

        const canvasW = Math.ceil(cols * w + w / 2);
        const canvasH = Math.ceil(rows * stepV + size * 0.5);

        this.canvas.width = canvasW;
        this.canvas.height = canvasH;
        this.canvas.style.width = canvasW + 'px';
        this.canvas.style.height = canvasH + 'px';

        if (this.ctx) {
            this.ctx.fillStyle = this.colorDead;
            this.ctx.fillRect(0, 0, canvasW, canvasH);
        }

        if (this.container) {
            this.container.style.width = (canvasW + 20) + 'px';
            this.container.style.height = (canvasH + 20) + 'px';
        }

        this._gridDirty = true;
    }

    /** Reserva/re-reserva arrays de actividad al tamaño del grid actual. */
    _allocActivityArrays() {
        if (!this.gridManager) return;
        const total = this.gridManager.width * this.gridManager.height;
        const cooldown = this._activityCooldown;
        this._activityAges = new Uint8Array(total).fill(cooldown);
        this._dyingAges = new Uint8Array(total).fill(cooldown);
        this._inCooling = new Uint8Array(total);
        this._inDying = new Uint8Array(total);
        this._coolingLen = 0;
        this._dyingLen = 0;
    }

    // ─── Interfaz pública ─────────────────────────────────────────────────

    getCellFromMouse(clientX, clientY) {
        const rect = this.canvas.getBoundingClientRect();
        const scaleX = this.canvas.width / rect.width;
        const scaleY = this.canvas.height / rect.height;
        const px = (clientX - rect.left) * scaleX;
        const py = (clientY - rect.top) * scaleY;
        return this.gridManager?.fromPixel(px, py, this.cellSize) ?? null;
    }

    // ─── Stubs de compatibilidad ──────────────────────────────────────────

    toggleGrid() {
        this.showGrid = !this.showGrid;
        this._gridDirty = true;
        this._isFirstRender = true;
        this.markAllDirty();
        return this.showGrid;
    }

    toggleGridHighlights() {
        return false;
    }

    reGrid() {
        this._gridDirty = true;
        this._isFirstRender = true;
        this.markAllDirty();
        return this.showGrid;
    }

    resizeCanvas() { /* gestionado internamente */
    }

    /** No-op: HexRenderer no usa color providers externos. */
    setColorProvider(fn) { /* no aplica */
    }

    /** No-op: ver markAllDirty. */
    markDirtyIndex(idx) {
    }

    destroy() {
        this._hexPath = null;
        this._gridOffscreen = null;
        this._gridOffscreenCtx = null;
        this._activityAges = null;
        this._dyingAges = null;
        this._inCooling = null;
        this._inDying = null;
        this._coolingLen = 0;
        this._dyingLen = 0;
        this.gridManager = null;
        this.ctx = null;
    }
}

export {HexRenderer};