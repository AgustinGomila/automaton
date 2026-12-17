import {SpecialEngineManager} from '../core/engines/special-engine-manager.js';

/**
 * DrawingTool — Herramientas de dibujo sobre el grid celular.
 *
 * Responsabilidades:
 *   - Dibujo continuo con interpolación Bresenham entre celdas y sin esquinas en L
 *   - Flood fill (bote de pintura) con BFS iterativo
 *
 * Recibe el automaton por referencia directa para acceder al grid, el
 * renderer y los engines activos. El estado de modificadores de teclado
 * (ctrlPressed) se lee desde CanvasController vía la referencia pasada
 * al constructor.
 */
class DrawingTool {

    /**
     * @param {Object}   options
     * @param {Object}   options.automaton      — instancia de CellularAutomaton
     * @param {Function} options.getCtrlPressed — () => boolean
     */
    constructor({automaton, getCtrlPressed}) {
        this.automaton = automaton;
        this._getCtrl = getCtrlPressed;
        this.lastCell = null;   // {x, y} de la última celda alcanzada por el trazo
        this._drawn = null;     // última celda emitida por advanceStroke
        this._pending = null;   // celda alcanzada que espera a la siguiente (filtro de L)
    }

    // =========================================
    // TRAZO SOBRE EL GRID RECTANGULAR
    // =========================================

    /** Inicia un trazo en (x, y); el llamador ya dibujó esa celda. */
    beginStroke(x, y) {
        this.lastCell = {x, y};
        this._drawn = {x, y};
        this._pending = null;
    }

    /**
     * Celdas a dibujar al llegar el trazo a (x, y): Bresenham desde la última celda,
     * sin esquinas en L ("pixel perfect"): si dos pasos ortogonales forman uno
     * diagonal, la celda del medio se omite y la línea queda 8-conexa y fina. Un ida
     * y vuelta (temblor del puntero) descarta la celda intermedia. La última celda
     * queda pendiente hasta conocer la siguiente (flushStroke la emite).
     * @returns {{x: number, y: number}[]}
     */
    advanceStroke(x, y) {
        const maxX = this.automaton.gridWidth - 1;
        const maxY = this.automaton.gridHeight - 1;
        x = Math.max(0, Math.min(x, maxX));
        y = Math.max(0, Math.min(y, maxY));

        const last = this.lastCell;
        if (!last) {
            this.beginStroke(x, y);
            return [];
        }
        if (last.x === x && last.y === y) return [];

        const out = [];
        for (const c of this._getLineCells(last.x, last.y, x, y)) {
            if (c.x === last.x && c.y === last.y) continue;
            const p = this._pending;
            const d = this._drawn;
            if (d && c.x === d.x && c.y === d.y) {
                this._pending = null;   // volvió a la última celda dibujada: p era una espuela
                continue;
            }
            if (p) {
                const corner = d
                    && Math.abs(c.x - d.x) === 1 && Math.abs(c.y - d.y) === 1
                    && Math.abs(p.x - d.x) + Math.abs(p.y - d.y) === 1
                    && Math.abs(c.x - p.x) + Math.abs(c.y - p.y) === 1;
                if (!corner) {
                    out.push(p);
                    this._drawn = p;
                }
            }
            this._pending = c;
        }
        this.lastCell = {x, y};
        return out;
    }

    /**
     * Emite la celda pendiente (fin del trazo o puntero quieto). Si el trazo sigue,
     * continúa desde ella.
     * @returns {{x: number, y: number}[]}
     */
    flushStroke() {
        const p = this._pending;
        if (!p) return [];
        this._pending = null;
        this._drawn = p;
        return [p];
    }

    /** Fin del trazo: descarta el estado (las celdas pendientes ya se emitieron). */
    endStroke() {
        this.lastCell = null;
        this._drawn = null;
        this._pending = null;
    }

    // =========================================
    // DIBUJO CONTINUO (pincel)
    // =========================================

    /**
     * Pincel: dibuja las celdas que advanceStroke() emite al llegar el trazo a (x, y),
     * o las que quedaban pendientes si flush. Llamado por cada punto del trazo
     * suavizado (CanvasController), sin stats ni render: el llamador los refresca
     * una vez por lote.
     *
     * @param {number} x
     * @param {number} y
     * @returns {boolean} si alguna celda cambió
     */
    handleContinuousDrawing(x, y) {
        return this.paintCells(this.advanceStroke(x, y));
    }

    /**
     * Pinta (o borra, con Ctrl) las celdas dadas, sin stats ni render. Sin guardar
     * estado de undo: el trazo es un solo paso, guardado por el setCell del clic
     * (serializar el grid por celda trababa el trazo a pantalla completa).
     * @returns {boolean} si alguna celda cambió
     */
    paintCells(cells) {
        const state = !this._getCtrl();
        let changed = false;
        for (const cell of cells) {
            if (this.automaton.setCell(cell.x, cell.y, state, false)) changed = true;
        }
        return changed;
    }

    /**
     * Algoritmo de Bresenham: devuelve todas las celdas del segmento (x0,y0)→(x1,y1).
     * Incluye los extremos. Corta el recorrido si supera gridWidth×2 celdas
     * para evitar loops en casos degenerados.
     *
     * @param {number} x0
     * @param {number} y0
     * @param {number} x1
     * @param {number} y1
     * @returns {{x: number, y: number}[]}
     */
    _getLineCells(x0, y0, x1, y1) {
        const cells = [];
        const dx = Math.abs(x1 - x0);
        const dy = Math.abs(y1 - y0);
        const sx = x0 < x1 ? 1 : -1;
        const sy = y0 < y1 ? 1 : -1;
        const maxW = this.automaton.gridWidth;
        const maxH = this.automaton.gridHeight;
        let err = dx - dy;

        while (true) {
            if (x0 >= 0 && x0 < maxW && y0 >= 0 && y0 < maxH) {
                cells.push({x: x0, y: y0});
            }
            if (x0 === x1 && y0 === y1) break;

            const e2 = 2 * err;
            if (e2 > -dy) {
                err -= dy;
                x0 += sx;
            }
            if (e2 < dx) {
                err += dx;
                y0 += sy;
            }

            if (cells.length > maxW * 2) break;
        }

        return cells;
    }

    // =========================================
    // FLOOD FILL (bote de pintura)
    // =========================================

    /**
     * BFS iterativo desde (startX, startY).
     * Rellena todas las celdas contiguas (vecindad Von Neumann) con el mismo
     * estado que la celda origen, cambiándolas a `fillState`.
     * Respeta bordes del grid (no toroidal).
     *
     * Maneja los estados especiales de RD2D, Generations y Langton
     * actualizando los grids internos de cada engine cuando está activo.
     *
     * @param {number} startX
     * @param {number} startY
     * @param {number} fillState — 0 (limpiar) o 1 (llenar)
     */
    floodFill(startX, startY, fillState) {
        const gw = this.automaton.gridWidth;
        const gh = this.automaton.gridHeight;

        const langton = this.automaton.specialMode === SpecialEngineManager.MODES.LANGTON
            && this.automaton.langtonEngine?.isActive;
        const rd2d = this.automaton.specialMode === SpecialEngineManager.MODES.RD2D
            && this.automaton.rd2dEngine?.isActive;
        const generations = this.automaton.specialMode === SpecialEngineManager.MODES.GENERATIONS
            && this.automaton.generationsEngine?.isActive;

        const rd2dStateGrid = rd2d ? this.automaton.rd2dEngine.stateGrid : null;
        const genStateGrid = generations ? this.automaton.generationsEngine.stateGrid : null;

        const getState = (gx, gy) => this.automaton.grid[gx]?.[gy] ?? 0;

        const targetState = getState(startX, startY);
        if (targetState === fillState) return;

        // Índice plano column-major: x * gh + y
        const visited = new Uint8Array(gw * gh);
        const queue = [startX * gh + startY];
        let head = 0;
        visited[queue[0]] = 1;

        while (head < queue.length) {
            const idx = queue[head++];
            const x = (idx / gh) | 0;
            const y = idx % gh;

            // Escribir estado según engine activo
            if (rd2d) {
                rd2dStateGrid[x][y] = fillState === 1 ? 15 : 0;
                this.automaton.grid[x][y] = fillState;
            } else if (generations) {
                genStateGrid[x][y] = fillState ? 1 : 0;
                this.automaton.grid[x][y] = fillState;
            } else {
                this.automaton.grid[x][y] = fillState;
            }
            this.automaton.renderer.markDirtyIndex(idx);

            // Langton: sincronizar hormiga vía API del engine
            if (langton) {
                if (fillState === 1) {
                    this.automaton.langtonEngine.addAnt(x, y, 0);
                } else {
                    this.automaton.eraseEngineAt(x, y);
                }
            }

            // Vecindad Von Neumann: N, S, E, W
            const neighbors = [
                x - 1 >= 0 ? (x - 1) * gh + y : -1,
                x + 1 < gw ? (x + 1) * gh + y : -1,
                y - 1 >= 0 ? x * gh + (y - 1) : -1,
                y + 1 < gh ? x * gh + (y + 1) : -1,
            ];

            for (const ni of neighbors) {
                if (ni < 0) continue;
                const nx = (ni / gh) | 0;
                const ny = ni % gh;
                if (!visited[ni] && getState(nx, ny) === targetState) {
                    visited[ni] = 1;
                    queue.push(ni);
                }
            }
        }

        if (head > 0) {
            this.automaton.updateStats();
            this.automaton.syncEngineAfterEdit();
            this.automaton.render();
        }
    }
}

export {DrawingTool};