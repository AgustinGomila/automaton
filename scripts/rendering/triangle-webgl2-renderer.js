import {AppConfig} from '../utils/config.js';
import {TriangleRenderer} from './triangle-renderer.js';

/** Índices de color por instancia (2 bits bajos del uint32 de instancia). */
const COLOR_ALIVE = 0;
const COLOR_BORN = 1;
const COLOR_DYING = 2;

/**
 * TriangleWebGL2Renderer — Renderer WebGL2 para el grid triangular.
 *
 * Canvas propio: #canvas ya tiene un contexto 2D (GridRenderer lo crea al
 * arrancar) y un canvas no puede cambiar de tipo de contexto, así que WebGL2
 * dibuja en un canvas superpuesto con pointer-events:none, como las grillas
 * overlay. #canvas conserva tamaño, layout y eventos del mouse (getCellFromMouse
 * mide sobre él).
 *
 * Viewport visible: el canvas WebGL (y la grilla overlay) cubre solo la parte de
 * #canvas visible en su contenedor con scroll, y el shader resta ese
 * desplazamiento. Con zoom alto #canvas mide decenas de millones de píxeles y
 * WebGL acota el drawing buffer (~33M px): un canvas WebGL de ese tamaño se
 * pintaba a menor resolución, estirado y corrido respecto de la grilla.
 *
 * Instancing: una instancia por triángulo visible (vivo, o muerto en cooldown
 * de muerte), un uint32 cada una = (q·rows + r)·4 + color. El vertex shader
 * deriva (q, r) y la orientación (△ si q+r es par) y replica la geometría de
 * TriangleRenderer, así el mouse (gridManager.fromCartesian) sigue coincidiendo.
 *
 * Efecto de actividad: born/dying con el esquema de HexRenderer (listas densas
 * de celdas enfriando + flags de pertenencia, sin Set). Destroboscopio lo apaga,
 * igual que en TriangleRenderer.
 *
 * Fallback: si WebGL2 no inicializa, o se pierde el contexto, delega en
 * TriangleRenderer (Canvas 2D) sobre #canvas.
 */
class TriangleWebGL2Renderer {
    constructor(options) {
        this.canvas = options.canvas;
        this.container = options.container;
        this.cellSize = options.cellSize || 20;
        this.showGrid = options.showGrid !== false;
        this.showActivityEffect = options.showActivityEffect !== false;
        this.destroboscope = options.destroboscope || false;

        // Colores — la UI los asigna directo como propiedades (EffectsController)
        this.colorAlive = options.colorAlive || '#ec4899';
        this.colorDead = options.colorDead || '#0f172a';
        this.colorGrid = options.colorGrid || 'rgba(255,255,255,0.1)';
        this.colorBorn = options.colorBorn || AppConfig.RENDER.COLOR_BORN;
        this.colorDying = options.colorDying || AppConfig.RENDER.COLOR_DYING;

        this.gridManager = null;

        // Actividad — mismo esquema que HexRenderer
        this._activityCooldown = AppConfig.RENDER.ACTIVITY_COOLDOWN;
        this._activityAges = null;   // Uint8Array — edad desde el nacimiento
        this._dyingAges = null;      // Uint8Array — edad desde la muerte
        this._inCooling = null;      // Uint8Array — flag: está en _coolingList
        this._inDying = null;
        this._coolingList = new Uint32Array(1024);
        this._dyingList = new Uint32Array(1024);
        this._coolingLen = 0;
        this._dyingLen = 0;

        // Instancias: CPU (cota = nº de celdas) y capacidad del buffer GPU
        this._instances = null;
        this._gpuCapacity = 0;

        this._colorCache = new Map();
        this._colors = new Float32Array(9);   // u_colors: alive, born, dying

        // Grilla: canvas 2D transparente encima del WebGL, se redibuja solo si cambia
        this._overlayCanvas = null;
        this._overlayCtx = null;
        this._gridDirty = true;

        // WebGL2
        this.gl = null;
        this._glCanvas = null;
        this.program = null;
        this.vao = null;
        this.cornerBuffer = null;
        this.instanceBuffer = null;
        this._uniforms = null;

        // Región visible de #canvas (px geométricos) y su contenedor con scroll
        this._view = {x: 0, y: 0, w: 0, h: 0};
        this._scrollEl = null;
        this._resizeObserver = null;
        this._viewRaf = 0;
        this._onViewportChange = () => {
            if (this._updateViewport() && !this._viewRaf) {
                this._viewRaf = requestAnimationFrame(() => {
                    this._viewRaf = 0;
                    this.render();
                });
            }
        };

        this._fallbackRenderer = null;
        this._useFallback = !this._initWebGL2();
        if (this._useFallback) {
            console.debug('TriangleWebGL2Renderer: WebGL2 no disponible, usando Canvas 2D');
            this._fallbackRenderer = this._createFallback();
        }
    }

    // =========================================
    // INICIALIZACIÓN WEBGL2
    // =========================================

    _initWebGL2() {
        if (!this.canvas) return false;

        const glCanvas = document.createElement('canvas');
        let gl = null;
        try {
            gl = glCanvas.getContext('webgl2', {
                alpha: false, antialias: true, depth: false, stencil: false,
                preserveDrawingBuffer: false
            });
        } catch (e) {
            gl = null;
        }
        if (!gl) return false;

        this.gl = gl;
        if (!this._initProgram() || !this._initBuffers()) {
            this._releaseGL();
            return false;
        }

        // background:transparent no hace falta (alpha:false pinta todo el bitmap);
        // la regla global `canvas { cursor: crosshair }` no aplica: sin eventos.
        glCanvas.style.cssText = 'position:absolute;pointer-events:none;';
        glCanvas.addEventListener('webglcontextlost', (e) => {
            // _releaseGL() (destroy) también pierde el contexto a propósito; el
            // evento llega después, con this.gl ya en null: no hay que hacer nada.
            if (!this.gl) return;
            e.preventDefault();
            this._switchToFallback();
        });
        this._glCanvas = glCanvas;
        this.canvas.insertAdjacentElement('afterend', glCanvas);

        // Re-encuadrar el viewport al hacer scroll o cambiar el tamaño del contenedor
        // (ventana, paneles): con la simulación en pausa no hay otro render que lo haga
        this._scrollEl = TriangleWebGL2Renderer._scrollParent(this.canvas);
        if (this._scrollEl) {
            this._scrollEl.addEventListener('scroll', this._onViewportChange, {passive: true});
            this._resizeObserver = new ResizeObserver(this._onViewportChange);
            this._resizeObserver.observe(this._scrollEl);
        }

        console.debug('✅ TriangleWebGL2Renderer: WebGL2 inicializado');
        return true;
    }

    _initProgram() {
        const gl = this.gl;

        // a_corner: vértices de △ en una caja unitaria (ancho = cellSize,
        // alto = cellSize·√3/2), y hacia abajo. ▽ espeja verticalmente.
        // a_cell:   (q·rows + r)·4 + color.
        const vsSource = `#version 300 es
        layout(location = 0) in vec2 a_corner;
        layout(location = 1) in uint a_cell;

        uniform vec2 u_canvasSize;   // tamaño del viewport visible
        uniform vec2 u_offset;       // esquina del viewport en px geométricos
        uniform float u_cellSize;
        uniform uint u_rows;
        uniform vec3 u_colors[3];

        flat out vec3 v_color;

        void main() {
            uint idx = a_cell >> 2u;
            uint q = idx / u_rows;
            uint r = idx - q * u_rows;

            vec2 c = a_corner;
            if (((q + r) & 1u) == 1u) c.y = 1.0 - c.y;   // ▽

            float h = u_cellSize * 0.8660254037844386;
            vec2 px = vec2((float(q) * 0.5 + c.x) * u_cellSize, (float(r) + c.y) * h);
            vec2 clip = (px - u_offset) / u_canvasSize * 2.0 - 1.0;
            gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);

            v_color = u_colors[a_cell & 3u];
        }`;

        const fsSource = `#version 300 es
        precision mediump float;
        flat in vec3 v_color;
        out vec4 outColor;
        void main() {
            outColor = vec4(v_color, 1.0);
        }`;

        const vs = this._compileShader(gl.VERTEX_SHADER, vsSource);
        const fs = this._compileShader(gl.FRAGMENT_SHADER, fsSource);
        if (!vs || !fs) return false;

        const program = gl.createProgram();
        gl.attachShader(program, vs);
        gl.attachShader(program, fs);
        gl.linkProgram(program);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            console.error('WebGL2 program link error:', gl.getProgramInfoLog(program));
            gl.deleteProgram(program);
            return false;
        }

        this.program = program;
        this._uniforms = {
            canvasSize: gl.getUniformLocation(program, 'u_canvasSize'),
            offset: gl.getUniformLocation(program, 'u_offset'),
            cellSize: gl.getUniformLocation(program, 'u_cellSize'),
            rows: gl.getUniformLocation(program, 'u_rows'),
            colors: gl.getUniformLocation(program, 'u_colors'),
        };
        return true;
    }

    _compileShader(type, source) {
        const gl = this.gl;
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
            console.error('WebGL2 shader compile error:', gl.getShaderInfoLog(shader));
            gl.deleteShader(shader);
            return null;
        }
        return shader;
    }

    _initBuffers() {
        const gl = this.gl;

        this.vao = gl.createVertexArray();
        gl.bindVertexArray(this.vao);

        // △: top, bottom-left, bottom-right (mismo orden que el Path2D 'up')
        this.cornerBuffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this.cornerBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0.5, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

        this.instanceBuffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribIPointer(1, 1, gl.UNSIGNED_INT, 0, 0);
        gl.vertexAttribDivisor(1, 1);

        gl.bindVertexArray(null);
        return gl.getError() === gl.NO_ERROR;
    }

    _releaseGL() {
        const gl = this.gl;
        if (gl && !gl.isContextLost()) {
            gl.deleteBuffer(this.cornerBuffer);
            gl.deleteBuffer(this.instanceBuffer);
            gl.deleteVertexArray(this.vao);
            gl.deleteProgram(this.program);
            gl.getExtension('WEBGL_lose_context')?.loseContext();
        }
        this.gl = null;
        this.program = null;
        this.vao = null;
        this.cornerBuffer = null;
        this.instanceBuffer = null;
        this._gpuCapacity = 0;
        this._glCanvas?.remove();
        this._glCanvas = null;
        this._scrollEl?.removeEventListener('scroll', this._onViewportChange);
        this._scrollEl = null;
        this._resizeObserver?.disconnect();
        this._resizeObserver = null;
        if (this._viewRaf) cancelAnimationFrame(this._viewRaf);
        this._viewRaf = 0;
    }

    // =========================================
    // FALLBACK CANVAS 2D
    // =========================================

    _createFallback() {
        return new TriangleRenderer({
            canvas: this.canvas, container: this.container,
            cellSize: this.cellSize, showGrid: this.showGrid,
            showActivityEffect: this.showActivityEffect,
            destroboscope: this.destroboscope,
            colorAlive: this.colorAlive, colorDead: this.colorDead,
            colorGrid: this.colorGrid,
            colorBorn: this.colorBorn, colorDying: this.colorDying,
        });
    }

    /** Contexto WebGL perdido: seguir con Canvas 2D sobre #canvas. */
    _switchToFallback() {
        if (this._useFallback) return;
        console.warn('TriangleWebGL2Renderer: contexto WebGL perdido, usando Canvas 2D');
        this._releaseGL();
        this._destroyOverlay();
        this._useFallback = true;
        this._fallbackRenderer = this._createFallback();
        if (this.gridManager) {
            this._fallbackRenderer.setGridManager(this.gridManager);
            this._fallbackRenderer.render();
        }
    }

    /** La UI asigna colores/cellSize como propiedades de este renderer. */
    _syncFallback() {
        const f = this._fallbackRenderer;
        f.colorAlive = this.colorAlive;
        f.colorDead = this.colorDead;
        f.colorBorn = this.colorBorn;
        f.colorDying = this.colorDying;
    }

    // =========================================
    // GRID MANAGER Y DIMENSIONES
    // =========================================

    setGridManager(gridManager) {
        this.gridManager = gridManager;
        if (this._useFallback) {
            this._fallbackRenderer.setGridManager(gridManager);
            return;
        }
        this._allocCellArrays();
        this._resizeCanvas();
    }

    /**
     * Redimensiona el canvas manteniendo la geometría triangular.
     * @param {number} gridSize — ignorado: las dimensiones vienen del gridManager
     * @param {number} [cellSize]
     */
    resize(gridSize, cellSize) {
        if (cellSize) this.cellSize = cellSize;
        if (this._useFallback) {
            this._fallbackRenderer.resize(gridSize, this.cellSize);
            return;
        }
        if (this.gridManager) this._resizeCanvas();
    }

    _allocCellArrays() {
        const total = this.gridManager.width * this.gridManager.height;
        const cooldown = this._activityCooldown;
        this._activityAges = new Uint8Array(total).fill(cooldown);
        this._dyingAges = new Uint8Array(total).fill(cooldown);
        this._inCooling = new Uint8Array(total);
        this._inDying = new Uint8Array(total);
        this._coolingLen = 0;
        this._dyingLen = 0;

        // Cota superior: todas las celdas visibles a la vez
        this._instances = new Uint32Array(total);
        const gl = this.gl;
        gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, total * 4, gl.DYNAMIC_DRAW);
        this._gpuCapacity = total;
    }

    /** Mismas dimensiones que TriangleRenderer._resizeCanvas(). */
    _resizeCanvas() {
        const size = this.cellSize;
        const h = size * Math.sqrt(3) / 2;
        const w = Math.ceil((this.gridManager.width - 1) * (size / 2) + size);
        const hgt = Math.ceil(this.gridManager.height * h);

        // #canvas: layout, eventos y escala de getCellFromMouse
        this.canvas.width = w;
        this.canvas.height = hgt;
        this.canvas.style.width = w + 'px';
        this.canvas.style.height = hgt + 'px';
        if (this.container) {
            this.container.style.width = (w + 20) + 'px';
            this.container.style.height = (hgt + 20) + 'px';
        }

        this._updateViewport(true);
    }

    /**
     * Recalcula la región de #canvas visible en su contenedor con scroll y
     * ajusta a ella el canvas WebGL y la grilla. Sin contenedor (canvas fuera
     * del DOM, p. ej. benchmark) la región es el canvas completo.
     * @param {boolean} [force] — re-aplicar aunque la región no haya cambiado
     * @returns {boolean} true si cambió
     */
    _updateViewport(force = false) {
        const cw = this.canvas.width;
        const ch = this.canvas.height;
        let x = 0, y = 0, w = cw, h = ch;

        if (this._scrollEl) {
            const c = this.canvas.getBoundingClientRect();
            const s = this._scrollEl.getBoundingClientRect();
            const left = s.left + this._scrollEl.clientLeft;
            const top = s.top + this._scrollEl.clientTop;
            x = Math.max(0, Math.floor(left - c.left));
            y = Math.max(0, Math.floor(top - c.top));
            w = Math.max(0, Math.min(cw, Math.ceil(left + this._scrollEl.clientWidth - c.left)) - x);
            h = Math.max(0, Math.min(ch, Math.ceil(top + this._scrollEl.clientHeight - c.top)) - y);
        }

        const v = this._view;
        if (!force && v.x === x && v.y === y && v.w === w && v.h === h) return false;
        v.x = x;
        v.y = y;
        v.w = w;
        v.h = h;

        const gc = this._glCanvas;
        gc.width = Math.max(1, w);
        gc.height = Math.max(1, h);
        this._placeOverCanvas(gc);
        this.gl.viewport(0, 0, this.gl.drawingBufferWidth, this.gl.drawingBufferHeight);
        this._gridDirty = true;
        return true;
    }

    /** Ubica un canvas sobre la región visible de #canvas (mismo origen que #canvas). */
    _placeOverCanvas(el) {
        const v = this._view;
        el.style.width = v.w + 'px';
        el.style.height = v.h + 'px';
        el.style.left = (this.canvas.offsetLeft + v.x) + 'px';
        el.style.top = (this.canvas.offsetTop + v.y) + 'px';
    }

    /** Primer ancestro con scroll (overflow auto/scroll), o null. */
    static _scrollParent(el) {
        for (let p = el.parentElement; p; p = p.parentElement) {
            const o = getComputedStyle(p);
            if (/(auto|scroll)/.test(o.overflow + o.overflowX + o.overflowY)) return p;
        }
        return null;
    }

    // =========================================
    // RENDER
    // =========================================

    render(options = {}) {
        if (!this.gridManager) return;
        if (this._useFallback) {
            this._syncFallback();
            this._fallbackRenderer.render(options);
            return;
        }

        const gl = this.gl;
        if (gl.isContextLost()) return;
        this._updateViewport();

        const n = this._fillInstances();

        const dead = this._rgb(this.colorDead);
        gl.clearColor(dead[0], dead[1], dead[2], 1);
        gl.clear(gl.COLOR_BUFFER_BIT);

        if (n > 0) {
            const colors = this._colors;
            colors.set(this._rgb(this.colorAlive), COLOR_ALIVE * 3);
            colors.set(this._rgb(this.colorBorn), COLOR_BORN * 3);
            colors.set(this._rgb(this.colorDying), COLOR_DYING * 3);

            const u = this._uniforms;
            gl.useProgram(this.program);
            gl.bindVertexArray(this.vao);
            gl.uniform2f(u.canvasSize, this._glCanvas.width, this._glCanvas.height);
            gl.uniform2f(u.offset, this._view.x, this._view.y);
            gl.uniform1f(u.cellSize, this.cellSize);
            gl.uniform1ui(u.rows, this.gridManager.height);
            gl.uniform3fv(u.colors, colors);

            gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
            gl.bufferSubData(gl.ARRAY_BUFFER, 0, this._instances, 0, n);
            gl.drawArraysInstanced(gl.TRIANGLES, 0, 3, n);
            gl.bindVertexArray(null);
        }

        if (this._gridDirty) this._drawGridOverlay();
    }

    /**
     * Llena _instances con los triángulos visibles, recorriendo por columna
     * (layout grid[q][r]; las edades usan el mismo índice q·rows + r). Solo las
     * columnas y filas que tocan el viewport: con zoom alto es una fracción del grid.
     * @returns {number} nº de instancias
     */
    _fillInstances() {
        const gm = this.gridManager;
        const rows = gm.height;
        const grid = gm.grid;
        const out = this._instances;
        let n = 0;

        // (q, r) ocupa x ∈ [q·cs/2, q·cs/2 + cs], y ∈ [r·h, (r+1)·h]
        const v = this._view;
        const half = this.cellSize / 2;
        const h = this.cellSize * Math.sqrt(3) / 2;
        const q0 = Math.max(0, Math.floor((v.x - this.cellSize) / half));
        const q1 = Math.min(gm.width, Math.ceil((v.x + v.w) / half) + 1);
        const r0 = Math.max(0, Math.floor(v.y / h));
        const r1 = Math.min(rows, Math.ceil((v.y + v.h) / h) + 1);

        if (!this.showActivityEffect || this.destroboscope) {
            for (let q = q0; q < q1; q++) {
                const col = grid[q];
                const base = q * rows;
                for (let r = r0; r < r1; r++) {
                    if (col[r]) out[n++] = (base + r) * 4;   // + COLOR_ALIVE
                }
            }
            return n;
        }

        const ages = this._activityAges;
        const dAges = this._dyingAges;
        const cooldown = this._activityCooldown;
        for (let q = q0; q < q1; q++) {
            const col = grid[q];
            const base = q * rows;
            for (let r = r0; r < r1; r++) {
                const i = base + r;
                if (col[r]) {
                    out[n++] = i * 4 + (ages[i] < cooldown ? COLOR_BORN : COLOR_ALIVE);
                } else if (dAges[i] < cooldown) {
                    out[n++] = i * 4 + COLOR_DYING;
                }
            }
        }
        return n;
    }

    /** Color CSS → [r, g, b] normalizado, cacheado por string. */
    _rgb(css) {
        let rgb = this._colorCache.get(css);
        if (!rgb) {
            rgb = TriangleWebGL2Renderer._parseColor(css);
            this._colorCache.set(css, rgb);
        }
        return rgb;
    }

    static _parseColor(css) {
        const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(css);
        if (m) return [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255];
        // Cualquier otro formato CSS: resolverlo pintando 1 px
        const c = document.createElement('canvas');
        c.width = c.height = 1;
        const ctx = c.getContext('2d');
        ctx.fillStyle = css;
        ctx.fillRect(0, 0, 1, 1);
        const d = ctx.getImageData(0, 0, 1, 1).data;
        return [d[0] / 255, d[1] / 255, d[2] / 255];
    }

    // =========================================
    // GRILLA (overlay 2D, redibujado solo al cambiar)
    // =========================================

    _drawGridOverlay() {
        this._gridDirty = false;
        if (!this.showGrid) {
            this._destroyOverlay();
            return;
        }

        if (!this._overlayCanvas) {
            // background:transparent sobreescribe la regla global
            //   canvas { background: #0f172a; }  (main.css)
            // que convertiría el overlay en un rectángulo opaco sobre el WebGL.
            this._overlayCanvas = document.createElement('canvas');
            this._overlayCanvas.style.cssText =
                'position:absolute;pointer-events:none;background:transparent;';
            this._overlayCtx = this._overlayCanvas.getContext('2d', {alpha: true});
            this._glCanvas.insertAdjacentElement('afterend', this._overlayCanvas);
        }

        const oc = this._overlayCanvas;
        const v = this._view;
        oc.width = Math.max(1, v.w);
        oc.height = Math.max(1, v.h);
        this._placeOverCanvas(oc);
        TriangleWebGL2Renderer._strokeGrid(this._overlayCtx, v, this.canvas.width, this.canvas.height,
            this.cellSize, this.gridManager.height, this.colorGrid);
    }

    /**
     * Aristas reales del grid triangular dentro del viewport `v` (coordenadas de
     * #canvas, cw×ch): misma geometría que TriangleRenderer._buildGridOffscreen()
     * (horizontales + diagonales k impar), solo las líneas que cruzan el viewport.
     */
    static _strokeGrid(ctx, v, cw, ch, size, rows, color) {
        const h = size * Math.sqrt(3) / 2;
        const w = size / 2;
        const SQRT3 = Math.sqrt(3);
        const x0 = v.x, x1 = v.x + v.w, y0 = v.y, y1 = v.y + v.h;
        const odd = (k) => (k % 2 !== 0 ? k : k + 1);

        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, v.w, v.h);
        ctx.setTransform(1, 0, 0, 1, -x0, -y0);
        ctx.strokeStyle = color;
        ctx.lineWidth = 0.5;
        ctx.beginPath();

        // Horizontales y = r·h
        for (let r = Math.max(0, Math.floor(y0 / h)); r <= rows; r++) {
            const y = r * h;
            if (y > Math.min(y1, ch)) break;
            ctx.moveTo(x0, y);
            ctx.lineTo(x1, y);
        }

        // Diagonales ↙ x + y/√3 = k·w (k impar): cruzan el viewport si k·w ∈ [x0 + y0/√3, x1 + y1/√3]
        for (let k = odd(Math.max(1, Math.floor((x0 + y0 / SQRT3) / w))); k * w <= x1 + y1 / SQRT3; k += 2) {
            const xi = k * w;
            ctx.moveTo(xi - y0 / SQRT3, y0);
            ctx.lineTo(xi - y1 / SQRT3, y1);
        }

        // Diagonales ↘ x − y/√3 = k·w (k impar): k·w ∈ [x0 − y1/√3, x1 − y0/√3], acotado a la geometría
        const kMin = Math.max(Math.ceil(-ch / SQRT3 / w), Math.floor((x0 - y1 / SQRT3) / w));
        const kEnd = Math.min(Math.floor(cw / w), Math.ceil((x1 - y0 / SQRT3) / w));
        for (let k = odd(kMin); k <= kEnd; k += 2) {
            const xi = k * w;
            ctx.moveTo(xi + y0 / SQRT3, y0);
            ctx.lineTo(xi + y1 / SQRT3, y1);
        }

        ctx.stroke();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
    }

    _destroyOverlay() {
        this._overlayCanvas?.remove();
        this._overlayCanvas = null;
        this._overlayCtx = null;
    }

    // =========================================
    // EFECTO DE ACTIVIDAD
    // =========================================

    static _growList(list) {
        const grown = new Uint32Array(list.length * 2);
        grown.set(list);
        return grown;
    }

    /**
     * Avanza contadores de actividad para celdas que cambiaron de estado.
     * Recibe índices empaquetados (q << 16) | r desde TriangleEngine.
     */
    updateActivityAges(changedCells) {
        if (this._useFallback) {
            this._fallbackRenderer.updateActivityAges(changedCells);
            return;
        }
        if (!this.gridManager || !this._activityAges || !changedCells?.length) return;

        const cooldown = this._activityCooldown;
        const rows = this.gridManager.height;
        const total = this.gridManager.width * rows;
        const grid = this.gridManager.grid;

        // Con más del 20% del grid cambiando el efecto es poco visible y caro:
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
            const q = p >>> 16;
            const r = p & 0xFFFF;
            const idx = q * rows + r;
            if (grid[q]?.[r]) {
                ages[idx] = 0;
                dAges[idx] = cooldown;     // su entrada en _dyingList queda obsoleta
                if (!inCooling[idx]) {
                    if (coolingLen === cooling.length) {
                        cooling = this._coolingList = TriangleWebGL2Renderer._growList(cooling);
                    }
                    cooling[coolingLen++] = idx;
                    inCooling[idx] = 1;
                }
            } else {
                dAges[idx] = 0;
                ages[idx] = cooldown;      // su entrada en _coolingList queda obsoleta
                if (!inDying[idx]) {
                    if (dyingLen === dying.length) {
                        dying = this._dyingList = TriangleWebGL2Renderer._growList(dying);
                    }
                    dying[dyingLen++] = idx;
                    inDying[idx] = 1;
                }
            }
        }

        // Avanzar cooldown de nacimientos (compactando la lista in-place)
        let w = 0;
        for (let k = 0; k < coolingLen; k++) {
            const idx = cooling[k];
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
        for (let k = 0; k < dyingLen; k++) {
            const idx = dying[k];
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

    /** Vacía las listas devolviendo sus celdas a la edad `cooldown` (sin efecto). */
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
        if (this._useFallback) {
            this._fallbackRenderer.resetActivity();
            return;
        }
        if (this._activityAges) this._activityAges.fill(this._activityCooldown);
        if (this._dyingAges) this._dyingAges.fill(this._activityCooldown);
        if (this._inCooling) this._dropActivityLists();
    }

    // =========================================
    // API compatible con TriangleRenderer
    // =========================================

    /** No-op: render() siempre redibuja todas las instancias. */
    markDirty(q, r) {
        if (this._useFallback) this._fallbackRenderer.markDirty(q, r);
    }

    /** No-op: ver markDirty. */
    markAllDirty() {
        if (this._useFallback) this._fallbackRenderer.markAllDirty();
    }

    toggleGrid() {
        this.showGrid = !this.showGrid;
        this._gridDirty = true;
        if (this._useFallback) this._fallbackRenderer.setConfig('showGrid', this.showGrid);
        return this.showGrid;
    }

    /**
     * Stub de compatibilidad con GridRenderer.toggleGridHighlights(): el grid
     * triangular no tiene líneas mayores/menores.
     * @returns {boolean} false — sin estado que conmutar
     */
    toggleGridHighlights() {
        return false;
    }

    getCellFromMouse(clientX, clientY) {
        if (!this.gridManager) return null;

        const rect = this.canvas.getBoundingClientRect();
        const scaleX = this.canvas.width / rect.width;
        const scaleY = this.canvas.height / rect.height;
        const x = (clientX - rect.left) * scaleX;
        const y = (clientY - rect.top) * scaleY;

        return this.gridManager.fromCartesian(x, y, this.cellSize);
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
        } else {
            return;
        }
        if (this._useFallback) this._fallbackRenderer.setConfig(key, value);
    }

    destroy() {
        this._destroyOverlay();
        this._releaseGL();
        if (this._fallbackRenderer) {
            this._fallbackRenderer.destroy();
            this._fallbackRenderer = null;
        }
        this.gridManager = null;
        this._instances = null;
        this._activityAges = null;
        this._dyingAges = null;
        this._inCooling = null;
        this._inDying = null;
        this._coolingLen = 0;
        this._dyingLen = 0;
    }
}

export {TriangleWebGL2Renderer};
