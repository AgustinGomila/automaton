import {AppConfig} from '../utils/config.js';

/**
 * NeighborhoodCalculator — Cálculo de vecindad para autómatas celulares.
 *
 * Tipos soportados:
 *   'moore'   — cuadrado completo de (2R+1)² − 1 celdas
 *   'neumann' — diamante (|dx|+|dy| ≤ R)
 *   'custom'  — lista arbitraria de offsets [{dx,dy}]
 *
 * Modos de borde (wrapMode):
 *   'both'       — toroidal: wrap en X e Y  (clásico ∞)
 *   'horizontal' — cilíndrico: wrap solo en X (↔)
 *   'vertical'   — cilíndrico: wrap solo en Y (↕)
 *   'none'       — plano: sin wrap en ningún eje (□)
 *
 * Soporta grids rectangulares: gridWidth para el eje X, gridHeight para Y.
 */

/**
 * Tipos de vecindad. Compartido por el core (este calculador, cellular-automaton),
 * la app (automaton) y la UI (display/rule-neighborhood/special-mode controllers).
 */
export const NeighborhoodType = Object.freeze({
    MOORE: 'moore',
    NEUMANN: 'neumann',
    CUSTOM: 'custom',
});

/**
 * Modos de borde (wrap) del grid. Compartido con automaton, ui-controller (select de wrap)
 * y display-controller (símbolos). NO confundir con la `direction` del motor Wolfram, que
 * reusa los valores 'horizontal'/'vertical' para otro concepto (eje de barrido).
 */
export const WrapMode = Object.freeze({
    BOTH: 'both',
    HORIZONTAL: 'horizontal',
    VERTICAL: 'vertical',
    NONE: 'none',
});

/** Valores válidos de wrapMode. */
const WRAP_MODES = Object.freeze(Object.values(WrapMode));

// =========================================
// CONTEO DE VECINOS DE TODO EL GRID
// automaton-worker.js tiene una copia de estas tres funciones (es un script
// clásico, no puede importarlas): mantenerlas sincronizadas.
// =========================================

/**
 * Radio r si los offsets son exactamente la caja Moore (2r+1)² sin el centro,
 * 0 si no. Habilita la suma de caja de countBox() también para vecindades custom.
 * @param {Array<{dx:number,dy:number}>} offsets
 * @returns {number}
 */
function boxRadiusOf(offsets) {
    let r = 0;
    for (const {dx, dy} of offsets) r = Math.max(r, Math.abs(dx), Math.abs(dy));
    if (r === 0 || offsets.length !== (2 * r + 1) ** 2 - 1) return 0;
    const seen = new Set();
    for (const {dx, dy} of offsets) {
        if (dx === 0 && dy === 0) return 0;
        seen.add(dx + ',' + dy);
    }
    return seen.size === offsets.length ? r : 0;
}

/**
 * Vecinos en la caja Moore de radio r (sin la celda propia), separable:
 *   1. vert[x·h+y] = Σ grid[x][y+dy], dy ∈ [−r, r]   — ventana deslizante por columna
 *   2. out = Σ vert[x+dx][y], dx ∈ [−r, r], − grid[x][y] — ventana deslizante sobre columnas
 * O(N) para cualquier r. Requiere r < width y r < height (un solo ajuste de wrap
 * por borde de ventana); con wrap y ventana mayor que el eje, una celda se cuenta
 * tantas veces como aparece en la ventana, igual que los offsets con módulo.
 */
function countBox(grid, w, h, r, wrapX, wrapY, vert, run, out) {
    // 1. Suma vertical por columna
    for (let x = 0; x < w; x++) {
        const col = grid[x];
        const base = x * h;
        let s = 0;
        for (let dy = -r; dy <= r; dy++) {
            let y = dy;
            if (y < 0) {
                if (!wrapY) continue;
                y += h;
            } else if (y >= h) {
                if (!wrapY) continue;
                y -= h;
            }
            s += col[y];
        }
        for (let y = 0; y < h; y++) {
            vert[base + y] = s;
            const enter = y + r + 1;   // fila que entra al avanzar a y+1
            const leave = y - r;       // fila que sale
            if (enter < h) s += col[enter];
            else if (wrapY) s += col[enter - h];
            if (leave >= 0) s -= col[leave];
            else if (wrapY) s -= col[leave + h];
        }
    }

    // 2. Suma horizontal deslizante; run[y] = Σ vert de las columnas de la ventana
    run.fill(0);
    for (let dx = -r; dx <= r; dx++) {
        let x = dx;
        if (x < 0) {
            if (!wrapX) continue;
            x += w;
        } else if (x >= w) {
            if (!wrapX) continue;
            x -= w;
        }
        const b = x * h;
        for (let y = 0; y < h; y++) run[y] += vert[b + y];
    }
    for (let x = 0; x < w; x++) {
        const col = grid[x];
        const base = x * h;
        for (let y = 0; y < h; y++) out[base + y] = run[y] - col[y];

        let enter = x + r + 1;
        let leave = x - r;
        if (enter >= w) enter = wrapX ? enter - w : -1;
        if (leave < 0) leave = wrapX ? leave + w : -1;
        if (enter >= 0) {
            const b = enter * h;
            for (let y = 0; y < h; y++) run[y] += vert[b + y];
        }
        if (leave >= 0) {
            const b = leave * h;
            for (let y = 0; y < h; y++) run[y] -= vert[b + y];
        }
    }
}

/**
 * Vecinos para offsets arbitrarios: por cada offset suma la columna fuente
 * desplazada sobre todo el grid. El wrap se resuelve una vez por columna (dx)
 * y partiendo el rango de y en tramos (dy), sin módulos en el bucle interno.
 */
function countByOffsets(grid, w, h, offsets, wrapX, wrapY, out) {
    out.fill(0);
    for (const o of offsets) {
        const dx = o.dx;
        let dy = o.dy;
        if (wrapY) dy %= h;                  // |dy| < h
        else if (dy >= h || dy <= -h) continue;
        const lo = Math.max(0, -dy);         // y + dy ∈ [0, h) para y ∈ [lo, hi)
        const hi = Math.min(h, h - dy);

        for (let x = 0; x < w; x++) {
            let sx = x + dx;
            if (sx < 0 || sx >= w) {
                if (!wrapX) continue;
                sx = ((sx % w) + w) % w;
            }
            const src = grid[sx];
            const base = x * h;
            for (let y = lo; y < hi; y++) out[base + y] += src[y + dy];
            if (wrapY) {
                for (let y = 0; y < lo; y++) out[base + y] += src[y + dy + h];
                for (let y = hi; y < h; y++) out[base + y] += src[y + dy - h];
            }
        }
    }
}

class NeighborhoodCalculator {
    /**
     * @param {Object}  options
     * @param {string}  options.type          — 'moore' | 'neumann' | 'custom'
     * @param {number}  options.radius        — 1..10 (default 1)
     * @param {string}  [options.wrapMode]    — 'both'|'horizontal'|'vertical'|'none' (default 'both')
     * @param {boolean} [options.wrapEdges]   — legacy: true='both', false='none'
     * @param {number}  options.gridWidth     — ancho del grid
     * @param {number}  options.gridHeight    — alto del grid
     */
    constructor(options = {}) {
        this.type = options.type || NeighborhoodType.MOORE;
        this.radius = Math.max(1, Math.min(options.radius || AppConfig.NEIGHBORHOOD.MIN_RADIUS, AppConfig.NEIGHBORHOOD.MAX_RADIUS));

        this.gridWidth = options.gridWidth || AppConfig.GRID.DEFAULT_WIDTH;
        this.gridHeight = options.gridHeight || AppConfig.GRID.DEFAULT_HEIGHT;

        this.wrapMode = NeighborhoodCalculator.resolveWrapMode(options);

        this._offsets = this._computeOffsets();
        this._boxRadius = boxRadiusOf(this._offsets);

        // Buffers de countAll(), reutilizados entre pasos
        this._counts = null;   // Uint16Array(w·h) — vecinos por celda
        this._vert = null;     // Uint8Array(w·h)  — suma vertical de la caja
        this._run = null;      // Uint16Array(h)   — suma horizontal deslizante
    }

    /** true cuando se puede usar el fastpath Moore radio-1 de RuleEngine. */
    get isFastPath() {
        return this.type === NeighborhoodType.MOORE && this.radius === 1;
    }

    /** Copia de los offsets activos. */
    get offsets() {
        return this._offsets.slice();
    }

    /** Backward-compat: true si hay wrap en ambos ejes. */
    get wrapEdges() {
        return this.wrapMode === WrapMode.BOTH;
    }

    get wrapX() {
        return this.wrapMode === WrapMode.BOTH || this.wrapMode === WrapMode.HORIZONTAL;
    }

    get wrapY() {
        return this.wrapMode === WrapMode.BOTH || this.wrapMode === WrapMode.VERTICAL;
    }

    /**
     * Resuelve el wrapMode desde opciones, con compatibilidad hacia atrás con wrapEdges boolean.
     * Prioridad: wrapMode explícito > wrapEdges boolean > 'both' por defecto.
     */
    static resolveWrapMode(options) {
        if (options.wrapMode !== undefined && WRAP_MODES.includes(options.wrapMode)) {
            return options.wrapMode;
        }
        if (options.wrapEdges !== undefined) {
            return options.wrapEdges ? WrapMode.BOTH : WrapMode.NONE;
        }
        return WrapMode.BOTH;
    }

    _computeOffsets() {
        const offsets = [];
        for (let dx = -this.radius; dx <= this.radius; dx++) {
            for (let dy = -this.radius; dy <= this.radius; dy++) {
                if (dx === 0 && dy === 0) continue;
                if (this.type === NeighborhoodType.NEUMANN && Math.abs(dx) + Math.abs(dy) > this.radius) continue;
                offsets.push({dx, dy});
            }
        }
        return offsets;
    }

    /**
     * Reconfigura la vecindad.
     *
     * @param {Object} options
     * @param {string}  [options.type]
     * @param {number}  [options.radius]
     * @param {string}  [options.wrapMode]   — 'both'|'horizontal'|'vertical'|'none'
     * @param {boolean} [options.wrapEdges]  — legacy: true='both', false='none'
     * @param {number}  [options.gridWidth]
     * @param {number}  [options.gridHeight]
     * @param {Array<{dx:number,dy:number}>} [options.offsets]
     */
    configure(options) {
        if (options.gridWidth !== undefined) this.gridWidth = options.gridWidth;
        if (options.gridHeight !== undefined) this.gridHeight = options.gridHeight;

        if (options.offsets !== undefined) {
            this._offsets = options.offsets.map(o => ({dx: o.dx | 0, dy: o.dy | 0}));
            this._boxRadius = boxRadiusOf(this._offsets);
            this.type = NeighborhoodType.CUSTOM;
            const newMode = NeighborhoodCalculator.resolveWrapMode(options);
            if (options.wrapMode !== undefined || options.wrapEdges !== undefined) this.wrapMode = newMode;
            return;
        }

        if (options.type !== undefined) this.type = options.type;
        if (options.radius !== undefined) this.radius = Math.max(1, Math.min(options.radius, 10));
        if (options.wrapMode !== undefined || options.wrapEdges !== undefined) {
            this.wrapMode = NeighborhoodCalculator.resolveWrapMode(options);
        }

        if (this.type !== NeighborhoodType.CUSTOM) {
            this._offsets = this._computeOffsets();
            this._boxRadius = boxRadiusOf(this._offsets);
        }
    }

    /**
     * Cuenta los vecinos vivos de todas las celdas de una vez (paso sin el
     * fastpath Moore r1). Reemplaza a countNeighbors() por celda — un callback,
     * un objeto por offset y dos módulos por vecino — con dos algoritmos:
     *   - Caja Moore de radio r (o custom que sea la caja completa): suma
     *     separable con ventanas deslizantes, O(N) para cualquier radio.
     *   - Resto (Von Neumann, custom): por offset suma la columna desplazada,
     *     O(N·K) sin ramas ni módulos en el bucle interno.
     * Resultado idéntico a countNeighbors() celda a celda en los 4 modos de wrap.
     *
     * @param {Uint8Array[]} grid — column-major
     * @param {number} width
     * @param {number} height
     * @returns {Uint16Array} vecinos por celda, índice x·height + y (buffer reutilizado)
     */
    countAll(grid, width, height) {
        const total = width * height;
        if (!this._counts || this._counts.length !== total) {
            this._counts = new Uint16Array(total);
            this._vert = null;
            this._run = null;
        }
        const r = this._boxRadius;
        if (r > 0 && r < width && r < height) {
            if (!this._vert) {
                this._vert = new Uint8Array(total);
                this._run = new Uint16Array(height);
            }
            countBox(grid, width, height, r, this.wrapX, this.wrapY, this._vert, this._run, this._counts);
        } else {
            countByOffsets(grid, width, height, this._offsets, this.wrapX, this.wrapY, this._counts);
        }
        return this._counts;
    }

    countNeighbors(x, y, getCell) {
        let count = 0;
        const {gridWidth, gridHeight, wrapX, wrapY} = this;
        for (const {dx, dy} of this._offsets) {
            let nx = x + dx;
            let ny = y + dy;
            if (wrapX) nx = ((nx % gridWidth) + gridWidth) % gridWidth;
            else if (nx < 0 || nx >= gridWidth) continue;
            if (wrapY) ny = ((ny % gridHeight) + gridHeight) % gridHeight;
            else if (ny < 0 || ny >= gridHeight) continue;
            count += getCell(nx, ny);
        }
        return count;
    }

    getNeighborCoordinates(x, y) {
        const neighbors = [];
        const {gridWidth, gridHeight, wrapX, wrapY} = this;
        for (const {dx, dy} of this._offsets) {
            let nx = x + dx;
            let ny = y + dy;
            if (wrapX) nx = ((nx % gridWidth) + gridWidth) % gridWidth;
            else if (nx < 0 || nx >= gridWidth) continue;
            if (wrapY) ny = ((ny % gridHeight) + gridHeight) % gridHeight;
            else if (ny < 0 || ny >= gridHeight) continue;
            neighbors.push({x: nx, y: ny});
        }
        return neighbors;
    }

    /**
     * Vecindad en la notación HROT de Golly (el R y el N de "R5,C0,S…,B…,NM"), o
     * null para Moore radio 1, que usa la notación B/S. Custom: "N@" + hex del
     * cuadrado (2R+1)² sin la célula central, fila por fila desde arriba (dy = −R)
     * y de izquierda a derecha, con el primer bit como el más significativo. Son
     * 4R(R+1) bits: siempre múltiplo de 4, sin relleno.
     * @returns {{radius: number, code: string}|null}
     */
    toHrot() {
        if (this.type === NeighborhoodType.MOORE) {
            return this.radius === 1 ? null : {radius: this.radius, code: 'NM'};
        }
        if (this.type === NeighborhoodType.NEUMANN) return {radius: this.radius, code: 'NN'};

        let r = 1;
        for (const {dx, dy} of this._offsets) r = Math.max(r, Math.abs(dx), Math.abs(dy));
        const active = new Set(this._offsets.map(({dx, dy}) => dx + ',' + dy));
        let hex = '', nibble = 0, bits = 0;
        for (let dy = -r; dy <= r; dy++) {
            for (let dx = -r; dx <= r; dx++) {
                if (dx === 0 && dy === 0) continue;
                nibble = (nibble << 1) | (active.has(dx + ',' + dy) ? 1 : 0);
                if (++bits === 4) {
                    hex += nibble.toString(16);
                    nibble = 0;
                    bits = 0;
                }
            }
        }
        return {radius: r, code: `N@${hex}`};
    }

    getInfo() {
        return {
            type: this.type,
            radius: this.radius,
            wrapMode: this.wrapMode,
            wrapEdges: this.wrapEdges,   // backward-compat
            neighborCount: this._offsets.length
        };
    }
}

export {NeighborhoodCalculator};