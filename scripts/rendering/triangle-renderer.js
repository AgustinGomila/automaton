import {AppConfig} from '../utils/config.js';
import {strokeTriangleGrid, VisibleViewport} from './visible-viewport.js';

/**
 * TriangleRenderer — Renderer Canvas 2D para el grid triangular: fallback de
 * TriangleWebGL2Renderer cuando no hay WebGL2.
 *
 * Dibuja en una capa propia del tamaño de la región visible (VisibleViewport):
 * #canvas solo aporta layout y eventos del mouse. Con zoom alto el contenido mide
 * decenas de millones de píxeles y un canvas 2D de ese tamaño excede el tope del
 * navegador y queda en blanco. Render siempre completo de la región visible.
 */
class TriangleRenderer {
    constructor(options) {
        this.canvas = options.canvas;
        this.container = options.container;
        this.cellSize = options.cellSize || AppConfig.GRID.MAX_CELL_SIZE;
        this.showGrid = options.showGrid !== false;
        this.showActivityEffect = options.showActivityEffect !== false;
        this.destroboscope = options.destroboscope || false;

        this.colorAlive = options.colorAlive || '#8b5cf6';
        this.colorDead = options.colorDead || '#0f172a';
        this.colorGrid = options.colorGrid || 'rgba(255,255,255,0.1)';
        this.colorBorn = options.colorBorn || AppConfig.RENDER.COLOR_BORN;
        this.colorDying = options.colorDying || AppConfig.RENDER.COLOR_DYING;

        this.gridManager = null;

        this._activityCooldown = AppConfig.RENDER.ACTIVITY_COOLDOWN;
        this._activityAges = null;
        this._dyingAges = null;
        this._coolingCells = new Set();
        this._dyingCells = new Set();
        this._pathCache = new Map();
        this._cachedCellSize = 0;

        // Capa de dibujo sobre la región visible de #canvas (hermana de #canvas)
        this._layer = document.createElement('canvas');
        this._layer.style.cssText = 'position:absolute;pointer-events:none;';
        this.ctx = this._layer.getContext('2d', {alpha: false});
        this.canvas.insertAdjacentElement('afterend', this._layer);
        this._viewport = new VisibleViewport(this.canvas, () => this.render());
        this._layerKey = '';

        // Grilla del tamaño de la región visible: se rehace al cambiar región o zoom
        this._gridOffscreen = null;
        this._gridOffscreenCtx = null;
        this._gridDirty = true;
    }

    setGridManager(gridManager) {
        this.gridManager = gridManager;
        this._rebuildPathCache();
        this._resizeCanvas();
        this._allocActivityArrays();
    }

    _rebuildPathCache() {
        if (this.cellSize === this._cachedCellSize) return;

        const size = this.cellSize;
        const h = size * Math.sqrt(3) / 2;

        // △ UP: vértice en top, base en bottom
        const pathUp = new Path2D();
        pathUp.moveTo(size * 0.5, 0);   // Top
        pathUp.lineTo(0, h);            // Bottom-left
        pathUp.lineTo(size, h);         // Bottom-right
        pathUp.closePath();

        // ▽ DOWN: vértice en bottom, base en top
        const pathDown = new Path2D();
        pathDown.moveTo(0, 0);          // Top-left
        pathDown.lineTo(size, 0);       // Top-right
        pathDown.lineTo(size * 0.5, h); // Bottom
        pathDown.closePath();

        this._pathCache.set('up', pathUp);
        this._pathCache.set('down', pathDown);
        this._cachedCellSize = size;
    }

    resize(gridSize, cellSize) {
        // Solo actualizar cellSize si se pasa explícitamente.
        // Cuando se llama solo con gridSize (resize de grid sin cambio de zoom),
        // se preserva el cellSize actual del renderer.
        if (cellSize) this.cellSize = cellSize;
        this._rebuildPathCache();
        if (this.gridManager) {
            this._resizeCanvas();
            this._allocActivityArrays();
        }
    }

    _resizeCanvas() {
        if (!this.gridManager) return;

        const size = this.cellSize;
        const h = size * Math.sqrt(3) / 2;

        // Dimensiones geométricas del contenido (base para render y getCellFromMouse).
        // El CSS refleja el contenido exactamente (sin stretch): los triángulos son
        // equiláteros.
        const width = Math.ceil((this.gridManager.width - 1) * (size / 2) + size);
        const height = Math.ceil((this.gridManager.height - 1) * h + h);
        this._viewport.setSize(width, height, this.container);
        this._syncLayer(true);
    }

    /** Ajusta la capa de dibujo a la región visible si cambió. */
    _syncLayer(force = false) {
        const vp = this._viewport;
        if (!force && vp.key === this._layerKey) return;
        this._layerKey = vp.key;
        this._layer.width = Math.max(1, vp.w);
        this._layer.height = Math.max(1, vp.h);
        vp.place(this._layer);
        this._gridDirty = true;
    }

    render(options = {}) {
        if (!this.gridManager) return;
        this._viewport.update();
        this._syncLayer();
        this._renderFull();
    }

    _renderFull() {
        const ctx = this.ctx;
        const vp = this._viewport;
        const width = this._layer.width;
        const height = this._layer.height;

        // Fondo
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.fillStyle = this.colorDead;
        ctx.fillRect(0, 0, width, height);

        // Grilla — blit del offscreen, O(1) por frame
        if (this.showGrid) {
            if (this._gridDirty) this._buildGridOffscreen();
            if (this._gridOffscreen) ctx.drawImage(this._gridOffscreen, 0, 0);
        }

        // Solo los triángulos que tocan la región visible. setTransform (1 call)
        // en lugar de save/translate/restore; coordenadas inline, sin objetos.
        const size = this.cellSize;
        const h = size * Math.sqrt(3) / 2;
        const w = size / 2;
        const gm = this.gridManager;
        const pathUp = this._pathCache.get('up');
        const pathDown = this._pathCache.get('down');
        const {q0, q1, r0, r1} = vp.triangleRange(size, gm.width, gm.height);

        for (let r = r0; r < r1; r++) {
            const py = r * h - vp.y;
            for (let q = q0; q < q1; q++) {
                const color = this._cellColor(q, r, gm.grid[q][r]);
                if (!color) continue;

                ctx.fillStyle = color;
                ctx.setTransform(1, 0, 0, 1, q * w - vp.x, py);
                ctx.fill(((q + r) & 1) === 0 ? pathUp : pathDown);
            }
        }
        ctx.setTransform(1, 0, 0, 1, 0, 0);
    }

    /** Grilla de la región visible en un offscreen de su tamaño (ver strokeTriangleGrid). */
    _buildGridOffscreen() {
        this._gridDirty = false;
        const w = this._layer.width;
        const h = this._layer.height;

        if (!this._gridOffscreen) {
            this._gridOffscreen = document.createElement('canvas');
            this._gridOffscreenCtx = this._gridOffscreen.getContext('2d', {alpha: true});
        }
        if (this._gridOffscreen.width !== w || this._gridOffscreen.height !== h) {
            this._gridOffscreen.width = w;
            this._gridOffscreen.height = h;
        } else {
            this._gridOffscreenCtx.clearRect(0, 0, w, h);
        }
        if (!this.showGrid) return;

        strokeTriangleGrid(this._gridOffscreenCtx, this._viewport, this.cellSize,
            this.gridManager.height, this.colorGrid);
    }

    /** No-op: render() siempre repinta completo la región visible. */
    markDirty(q, r) {
    }

    /** No-op: ver markDirty. */
    markAllDirty() {
    }

    toggleGrid() {
        this.showGrid = !this.showGrid;
        this._gridDirty = true;
        return this.showGrid;
    }

    /**
     * Stub de compatibilidad con GridRenderer.toggleGridHighlights().
     * El renderer triangular no diferencia entre grilla simple y resaltada
     * (no tiene concepto de líneas mayores/menores), por lo que esta operación
     * es un no-op que devuelve false para indicar que el estado no cambió.
     * @returns {boolean} false — sin estado que conmutar
     */
    toggleGridHighlights() {
        return false;
    }

    getCellFromMouse(clientX, clientY) {
        if (!this.gridManager) return null;
        const {x, y} = this._viewport.toContent(clientX, clientY);
        return this.gridManager.fromCartesian(x, y, this.cellSize);
    }

    _cellColor(q, r, alive) {
        if (!this.showActivityEffect || this.destroboscope) return alive ? this.colorAlive : null;
        const idx = q * this.gridManager.height + r;
        const cooldown = this._activityCooldown;
        if (alive) return this._activityAges[idx] < cooldown ? this.colorBorn : this.colorAlive;
        return this._dyingAges[idx] < cooldown ? this.colorDying : null;
    }

    _allocActivityArrays() {
        if (!this.gridManager) return;
        const total = this.gridManager.width * this.gridManager.height;
        const cooldown = this._activityCooldown;
        this._activityAges = new Uint8Array(total).fill(cooldown);
        this._dyingAges = new Uint8Array(total).fill(cooldown);
        this._coolingCells.clear();
        this._dyingCells.clear();
    }

    /**
     * Registra las celdas que cambiaron en un paso; las edades avanzan una vez
     * por lote en advanceActivity() (cooldown en frames).
     * Recibe packed ints (q<<16|r) de TriangleEngine; _activityAges usa índice
     * plano (q*rows+r).
     */
    updateActivityAges(changedCells) {
        if (!this.gridManager || !this._activityAges || !changedCells?.length) return;

        const cooldown = this._activityCooldown;
        const rows = this.gridManager.height;
        const total = this.gridManager.width * rows;
        const grid = this.gridManager.grid;

        // Si más del 20% del grid cambió, el tracking de actividad es costoso
        // (sets O(N)) y visualmente poco significativo — saltearlo este frame.
        // Las celdas que enfriaban vuelven a su edad base: vaciar los Set sin
        // restaurarlas dejaba su color born/dying fijo.
        if (changedCells.length > total * AppConfig.RENDER.ACTIVITY_MAX_CHANGE_FRACTION) {
            for (const idx of this._coolingCells) this._activityAges[idx] = cooldown;
            for (const idx of this._dyingCells) this._dyingAges[idx] = cooldown;
            this._coolingCells.clear();
            this._dyingCells.clear();
            return;
        }

        for (let i = 0; i < changedCells.length; i++) {
            const cell = changedCells[i];
            const q = (cell >>> 16) & 0x7FFF;   // bit 31: nació (ver TriangleEngine)
            const r = cell & 0xFFFF;
            const idx = q * rows + r;

            if (grid[q]?.[r]) {
                this._activityAges[idx] = 0;
                this._coolingCells.add(idx);
                this._dyingAges[idx] = cooldown;
                this._dyingCells.delete(idx);
            } else {
                this._dyingAges[idx] = 0;
                this._dyingCells.add(idx);
                this._activityAges[idx] = cooldown;
                this._coolingCells.delete(idx);
            }
        }
    }

    /** Avanza un frame las edades de actividad (una vez por lote, tras el último paso). */
    advanceActivity() {
        if (!this._activityAges) return;
        const cooldown = this._activityCooldown;
        for (const idx of this._coolingCells) {
            this._activityAges[idx]++;
            if (this._activityAges[idx] >= cooldown) this._coolingCells.delete(idx);
        }

        for (const idx of this._dyingCells) {
            this._dyingAges[idx]++;
            if (this._dyingAges[idx] >= cooldown) this._dyingCells.delete(idx);
        }
    }

    resetActivity() {
        if (this._activityAges) this._activityAges.fill(this._activityCooldown);
        if (this._dyingAges) this._dyingAges.fill(this._activityCooldown);
        this._coolingCells.clear();
        this._dyingCells.clear();
    }

    getConfig(key) {
        if (key === 'showGrid') return this.showGrid;
        if (key === 'showActivityEffect') return this.showActivityEffect;
        if (key === 'destroboscope') return this.destroboscope;
        return undefined;
    }

    setConfig(key, value) {
        if (key === 'showGrid') {
            this.showGrid = value;
            this._gridDirty = true;
        } else if (key === 'showActivityEffect') {
            this.showActivityEffect = value;
            if (!value) this.resetActivity();
        } else if (key === 'destroboscope') {
            this.destroboscope = value;
            this.resetActivity();
        }
    }

    destroy() {
        this._viewport.destroy();
        this._layer.remove();
        this.gridManager = null;
        this._activityAges = null;
        this._dyingAges = null;
        this._gridOffscreen = null;
        this._gridOffscreenCtx = null;
        this._coolingCells.clear();
        this._dyingCells.clear();
        this._pathCache.clear();
    }
}

export {TriangleRenderer};
