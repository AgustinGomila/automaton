import {AppConfig} from '../utils/config.js';
import {HexGridManager} from '../core/hex-grid-manager.js';
import {VisibleViewport} from './visible-viewport.js';

/**
 * HexRenderer — Renderer Canvas 2D para grids hexagonales (pointy-top, odd-r).
 *
 * Región visible (VisibleViewport): dibuja en una capa propia del tamaño de la
 * parte visible del contenido; #canvas solo aporta layout, scroll y mouse. Con
 * zoom alto el contenido mide cientos de millones de píxeles (206 Mpx a zoom 20):
 * un canvas de ese tamaño costaba ~0.5 s por render y rozaba el tope del navegador.
 *
 * Estrategia de render (siempre completo de la región visible, ver render()):
 *   - Hexágonos chicos (radio ≤ RENDER.HEX_PIXEL_PATH_MAX_SIZE): path pixel —
 *     mapa píxel→celda del contenido completo, precalculado por geometría al
 *     cambiar zoom o grid; por frame, color por celda y la ventana visible del
 *     mapa a un único putImageData. Sin antialiasing.
 *   - Hexágonos grandes: path vectorial, un fill() por celda viva visible.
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
        this.container = options.container;

        // Capa de dibujo sobre la región visible de #canvas (hermana de #canvas)
        this._layer = document.createElement('canvas');
        this._layer.style.cssText = 'position:absolute;pointer-events:none;';
        this.ctx = this._layer.getContext('2d', {alpha: false});
        this.canvas.insertAdjacentElement('afterend', this._layer);
        this._viewport = new VisibleViewport(this.canvas, () => this.render());
        this._layerKey = '';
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

        // Path pixel (hexágonos chicos): mapa píxel→celda del contenido completo y
        // colores por celda (se reconstruyen al cambiar radio o dimensiones) y
        // framebuffer del tamaño de la región visible.
        this._pixMap = null;       // Int32Array(px del contenido) — índice de celda; N = fondo
        this._pixMapKey = '';
        this._cellColor32 = null;  // Uint32Array(N + 1) — color por celda; [N] = fondo
        this._imageData = null;    // ImageData de la región visible
        this._pix32 = null;        // Uint32Array sobre el buffer de _imageData
        this._color32Cache = new Map();
        this._colorLut = new Uint32Array(8);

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

    /** Duplica la capacidad de una lista de actividad conservando su contenido. */
    static _growList(list) {
        const grown = new Uint32Array(list.length * 2);
        grown.set(list);
        return grown;
    }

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
        if (changedCells.length > total * AppConfig.RENDER.ACTIVITY_MAX_CHANGE_FRACTION) {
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
        this._viewport.update();
        this._syncLayer();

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
        if (this._usePixelPath()) {
            this._renderFullPixel();
            return;
        }

        const ctx = this.ctx;
        const vp = this._viewport;
        const {w, stepV, halfW} = this._geom;
        const grid = this.gridManager.grid;
        const {c0, c1, r0, r1} = this._visibleRange();

        // 1. Fondo
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.fillStyle = this.colorDead;
        ctx.fillRect(0, 0, this._layer.width, this._layer.height);

        // 2. Celdas visibles — solo fill, sin stroke individual; coordenadas del
        //    contenido desplazadas a la región visible con una transformación
        ctx.setTransform(1, 0, 0, 1, -vp.x, -vp.y);
        for (let c = c0; c < c1; c++) {
            const col = grid[c];
            for (let r = r0; r < r1; r++) {
                const color = this._cellColor(c, r, col[r]);
                if (color) {
                    ctx.fillStyle = color;
                    this._fillCell(ctx, c, r, w, stepV, halfW);
                }
            }
        }
        ctx.setTransform(1, 0, 0, 1, 0, 0);

        // 3. Grilla — blit del offscreen, O(1) por frame
        if (this.showGrid) {
            if (this._gridDirty) this._buildGridOffscreen();
            if (this._gridOffscreen) ctx.drawImage(this._gridOffscreen, 0, 0);
        }
    }

    /**
     * Columnas y filas cuyas celdas tocan la región visible. La celda (c, r)
     * ocupa x ∈ [cx − halfW, cx + halfW] (cx = c·w + halfW, +halfW en filas
     * impares) e y ∈ [cy − size, cy + size] (cy = r·stepV + size).
     */
    _visibleRange() {
        const vp = this._viewport;
        const {size, w, stepV} = this._geom;
        return {
            c0: Math.max(0, Math.floor(vp.x / w) - 1),
            c1: Math.min(this.gridManager.width, Math.ceil((vp.x + vp.w) / w) + 1),
            r0: Math.max(0, Math.floor((vp.y - 2 * size) / stepV)),
            r1: Math.min(this.gridManager.height, Math.ceil((vp.y + vp.h) / stepV) + 1),
        };
    }

    // ─── Path pixel (hexágonos chicos) ────────────────────────────────────

    _usePixelPath() {
        // El tope aplica al contenido completo: el mapa píxel→celda lo cubre entero
        return this._geom.size <= AppConfig.RENDER.HEX_PIXEL_PATH_MAX_SIZE
            && this._viewport.width * this._viewport.height <= AppConfig.RENDER.HEX_PIXEL_PATH_MAX_CANVAS_PIXELS;
    }

    /**
     * Render completo por píxeles: color de cada celda (vivo/born/dying/fondo)
     * en una pasada sobre el grid y luego cada píxel toma el color de su celda
     * vía _pixMap. Costo O(celdas + píxeles), sin una llamada de canvas por
     * celda; la grilla se blitea encima como en el path vectorial.
     */
    _renderFullPixel() {
        this._ensurePixelMap();
        const rows = this.gridManager.height;
        const cols = this.gridManager.width;
        const grid = this.gridManager.grid;
        const colors = this._cellColor32;
        const dead32 = this._cssToU32(this.colorDead);
        const alive32 = this._cssToU32(this.colorAlive);
        const act = this.showActivityEffect;
        const born32 = act ? this._cssToU32(this.colorBorn) : alive32;
        const dying32 = act ? this._cssToU32(this.colorDying) : dead32;
        const cooldown = this._activityCooldown;
        const ages = this._activityAges;
        const dAges = this._dyingAges;

        // 1. Color por celda (índice plano c * rows + r); colors[N] = fondo.
        //    Sin ramas: LUT indexada por vivo | born<<1 | dying<<2 (las celdas
        //    vivas/muertas al azar hacían impredecibles las ramas: 4.9 → 3.2 ms).
        const lut = this._colorLut;
        for (let k = 0; k < 8; k++) {
            lut[k] = (k & 1)
                ? (act && (k & 2) ? born32 : alive32)
                : (act && (k & 4) ? dying32 : dead32);
        }
        for (let c = 0; c < cols; c++) {
            const col = grid[c];
            const base = c * rows;
            for (let r = 0; r < rows; r++) {
                const i = base + r;
                colors[i] = lut[col[r] | ((ages[i] < cooldown) << 1) | ((dAges[i] < cooldown) << 2)];
            }
        }
        colors[cols * rows] = dead32;

        // 2. Píxeles de la región visible: cada fila toma su tramo del mapa
        const map = this._pixMap;
        const pix = this._pix32;
        const vp = this._viewport;
        const W = vp.width;
        for (let y = 0, o = 0; y < vp.h; y++) {
            const src = (vp.y + y) * W + vp.x;
            for (let x = 0; x < vp.w; x++) pix[o++] = colors[map[src + x]];
        }
        this.ctx.putImageData(this._imageData, 0, 0);

        // 3. Grilla — blit del offscreen
        if (this.showGrid) {
            if (this._gridDirty) this._buildGridOffscreen();
            if (this._gridOffscreen) this.ctx.drawImage(this._gridOffscreen, 0, 0);
        }
    }

    /**
     * Construye (si cambió la geometría) el mapa píxel→celda: cada píxel apunta
     * a la celda cuyo hexágono contiene su centro (x+0.5, y+0.5), o a N (fondo)
     * si no cae en ninguno (márgenes del canvas). Es la teselación exacta de la
     * malla odd-r: el ancho √3·size no es entero, así que no sirve una plantilla
     * única por celda. O(píxeles × 4 candidatos), solo al cambiar canvas/zoom.
     */
    _ensurePixelMap() {
        // Framebuffer: tamaño de la región visible
        const vp = this._viewport;
        if (!this._imageData || this._imageData.width !== Math.max(1, vp.w) || this._imageData.height !== Math.max(1, vp.h)) {
            this._imageData = new ImageData(Math.max(1, vp.w), Math.max(1, vp.h));
            this._pix32 = new Uint32Array(this._imageData.data.buffer);
        }

        // Mapa: contenido completo, solo al cambiar radio o dimensiones (no con el scroll)
        const W = vp.width, H = vp.height;
        const cols = this.gridManager.width, rows = this.gridManager.height;
        const {size, w, stepV, halfW} = this._geom;
        const key = `${W}x${H}|${size}|${cols}x${rows}`;
        if (key === this._pixMapKey) return;

        const n = cols * rows;
        const map = new Int32Array(W * H);
        // Hexágono pointy-top de radio s centrado en (cx, cy) contiene (x, y) sii
        //   |dx| ≤ halfW  y  |dx|/√3 + |dy| ≤ size  (con tolerancia para bordes)
        const invSqrt3 = 1 / Math.sqrt(3);
        const eps = 1e-9;
        for (let y = 0; y < H; y++) {
            const py = y + 0.5;
            // Filas candidatas: la del centro más cercano y la siguiente hacia arriba
            const r0 = Math.floor((py - size) / stepV);
            const rowBase = y * W;
            for (let x = 0; x < W; x++) {
                const px = x + 0.5;
                let cell = n;
                for (let r = r0; r <= r0 + 1 && cell === n; r++) {
                    if (r < 0 || r >= rows) continue;
                    const cy = r * stepV + size;
                    const ady = Math.abs(py - cy);
                    if (ady > size + eps) continue;
                    const x0 = (r & 1) ? w : halfW;               // centro de la col 0
                    const c0 = Math.floor((px - x0) / w + 0.5);   // columna más cercana
                    for (let c = c0 - 1; c <= c0 + 1; c++) {
                        if (c < 0 || c >= cols) continue;
                        const adx = Math.abs(px - (x0 + c * w));
                        if (adx <= halfW + eps && adx * invSqrt3 + ady <= size + eps) {
                            cell = c * rows + r;
                            break;
                        }
                    }
                }
                map[rowBase + x] = cell;
            }
        }

        this._pixMap = map;
        this._pixMapKey = key;
        this._cellColor32 = new Uint32Array(n + 1);
    }

    /**
     * Color CSS → uint32 RGBA little-endian (cacheado). Normaliza vía
     * ctx.fillStyle, que devuelve '#rrggbb' o 'rgba(r, g, b, a)'.
     * @param {string} css
     * @returns {number}
     */
    _cssToU32(css) {
        let v = this._color32Cache.get(css);
        if (v !== undefined) return v;
        this.ctx.fillStyle = css;
        const norm = String(this.ctx.fillStyle);
        let r = 0, g = 0, b = 0;
        if (norm[0] === '#') {
            r = parseInt(norm.slice(1, 3), 16);
            g = parseInt(norm.slice(3, 5), 16);
            b = parseInt(norm.slice(5, 7), 16);
        } else {
            const m = norm.match(/[\d.]+/g) || [];
            r = +m[0] | 0;
            g = +m[1] | 0;
            b = +m[2] | 0;
        }
        v = (0xFF000000 | (b << 16) | (g << 8) | r) >>> 0;
        this._color32Cache.set(css, v);
        return v;
    }

    // ─── Helpers de color y dibujado ──────────────────────────────────────

    /**
     * Color de relleno según estado de actividad.
     * Retorna null para celdas muertas sin efecto dying activo.
     */
    _cellColor(c, r, alive) {
        if (!this.showActivityEffect) {
            return alive ? this.colorAlive : null;
        }
        const idx = c * this.gridManager.height + r;
        const cooldown = this._activityCooldown;
        if (alive) {
            return this._activityAges[idx] < cooldown ? this.colorBorn : this.colorAlive;
        }
        return this._dyingAges[idx] < cooldown ? this.colorDying : null;
    }

    /**
     * Fill sin stroke — usado en _renderFull.
     * Evita save/translate/restore: coordenadas absolutas via _vx/_vy.
     */
    _fillCell(ctx, c, r, w, stepV, halfW) {
        const offset = (r & 1) ? halfW : 0;
        const cx = c * w + offset + halfW;
        const cy = r * stepV + this._geom.size;
        const vx = this._vx, vy = this._vy;

        ctx.beginPath();
        ctx.moveTo(cx + vx[0], cy + vy[0]);
        ctx.lineTo(cx + vx[1], cy + vy[1]);
        ctx.lineTo(cx + vx[2], cy + vy[2]);
        ctx.lineTo(cx + vx[3], cy + vy[3]);
        ctx.lineTo(cx + vx[4], cy + vy[4]);
        ctx.lineTo(cx + vx[5], cy + vy[5]);
        ctx.closePath();
        ctx.fill();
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

        const vp = this._viewport;
        const cw = this._layer.width;
        const ch = this._layer.height;
        const H = vp.height;   // alto del contenido: los trazos van de y=0 a H

        if (!this._gridOffscreen) {
            this._gridOffscreen = document.createElement('canvas');
            this._gridOffscreenCtx = this._gridOffscreen.getContext('2d', {alpha: true});
        }
        if (this._gridOffscreen.width !== cw || this._gridOffscreen.height !== ch) {
            this._gridOffscreen.width = cw;
            this._gridOffscreen.height = ch;
        }

        const octx = this._gridOffscreenCtx;
        octx.setTransform(1, 0, 0, 1, 0, 0);
        octx.clearRect(0, 0, cw, ch);

        if (!this.showGrid) {
            this._gridDirty = false;
            return;
        }

        const {halfW, size} = this._geom;
        const SQRT3 = Math.sqrt(3);
        const x0 = vp.x, x1 = vp.x + vp.w, y0 = vp.y, y1 = vp.y + vp.h;

        // Coordenadas del contenido desplazadas a la región visible. Cada línea se
        // traza completa desde y=0 (el canvas recorta): así el patrón de trazos
        // conserva la fase que tiene en el contenido. Solo las líneas que cruzan
        // la región visible.
        octx.setTransform(1, 0, 0, 1, -x0, -y0);
        octx.strokeStyle = this.colorGrid;
        octx.lineWidth = 0.6;
        octx.setLineDash([size, 2 * size]);
        octx.lineDashOffset = 0;

        // ── Familia A: verticales x = n×halfW ────────────────────────────
        octx.beginPath();
        for (let n = Math.max(0, Math.floor(x0 / halfW)); n <= Math.ceil(x1 / halfW); n++) {
            const x = n * halfW;
            const yStart = (n & 1) ? 2 * size : size * 0.5;
            octx.moveTo(x, yStart);
            octx.lineTo(x, H);
        }
        octx.stroke();

        // ── Familia B: diagonales ↘ x = n×halfW + y√3 (n impar) ──────────
        {
            const nMin = Math.max(Math.ceil(-H * SQRT3 / halfW), Math.floor((x0 - y1 * SQRT3) / halfW));
            const nMax = Math.ceil((x1 - y0 * SQRT3) / halfW);
            const nStart = (nMin & 1) ? nMin : nMin + 1;
            octx.beginPath();
            for (let n = nStart; n <= nMax; n += 2) {
                octx.moveTo(n * halfW, 0);
                octx.lineTo(n * halfW + H * SQRT3, H);
            }
            octx.stroke();
        }

        // ── Familia C: diagonales ↗ x = n×halfW − y√3 (n impar) ──────────
        {
            const nMin = Math.max(1, Math.floor((x0 + y0 * SQRT3) / halfW));
            const nMax = Math.ceil((x1 + y1 * SQRT3) / halfW);
            const nStart = (nMin & 1) ? nMin : nMin + 1;
            octx.beginPath();
            for (let n = nStart; n <= nMax; n += 2) {
                octx.moveTo(n * halfW, 0);
                octx.lineTo(n * halfW - H * SQRT3, H);
            }
            octx.stroke();
        }

        octx.setLineDash([]);
        octx.setTransform(1, 0, 0, 1, 0, 0);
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
        this._viewport.setSize(canvasW, canvasH, this.container);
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
        this.ctx.fillStyle = this.colorDead;
        this.ctx.fillRect(0, 0, this._layer.width, this._layer.height);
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
        const {x, y} = this._viewport.toContent(clientX, clientY);
        return this.gridManager?.fromPixel(x, y, this.cellSize) ?? null;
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
        this._viewport.destroy();
        this._layer.remove();
        this._hexPath = null;
        this._gridOffscreen = null;
        this._gridOffscreenCtx = null;
        this._activityAges = null;
        this._dyingAges = null;
        this._inCooling = null;
        this._inDying = null;
        this._coolingLen = 0;
        this._dyingLen = 0;
        this._pixMap = null;
        this._pixMapKey = '';
        this._cellColor32 = null;
        this._imageData = null;
        this._pix32 = null;
        this.gridManager = null;
        this.ctx = null;
    }
}

export {HexRenderer};