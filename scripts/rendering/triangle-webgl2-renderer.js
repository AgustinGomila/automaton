import {AppConfig} from '../utils/config.js';
import {TriangleRenderer} from './triangle-renderer.js';
import {strokeTriangleGrid, VisibleViewport} from './visible-viewport.js';

/** Índices de color por instancia (2 bits bajos del uint32 de instancia). */
const COLOR_ALIVE = 0;
const COLOR_BORN = 1;
const COLOR_DYING = 2;

/** Códigos por triángulo del path pixel (textura R8UI); índice en u_colors. */
const CODE_DEAD = 0;
const CODE_ALIVE = 1;
const CODE_BORN = 2;
const CODE_DYING = 3;

/**
 * TriangleWebGL2Renderer — Renderer WebGL2 para el grid triangular.
 *
 * Canvas propio: #canvas ya tiene un contexto 2D (GridRenderer lo crea al
 * arrancar) y un canvas no puede cambiar de tipo de contexto, así que WebGL2
 * dibuja en un canvas superpuesto con pointer-events:none, como las grillas
 * overlay. #canvas conserva tamaño, layout y eventos del mouse (getCellFromMouse
 * mide sobre él).
 *
 * Viewport visible (VisibleViewport): el canvas WebGL y la grilla overlay cubren
 * solo la parte visible del contenido en su contenedor con scroll, y el shader
 * resta ese desplazamiento. Con zoom alto el contenido mide decenas de millones
 * de píxeles y WebGL acota el drawing buffer (~33M px): un canvas WebGL de ese
 * tamaño se pintaba a menor resolución, estirado y corrido respecto de la grilla.
 *
 * Instancing: una instancia por triángulo visible (vivo, o muerto en cooldown
 * de muerte), un uint32 cada una = (q·rows + r)·4 + color. El vertex shader
 * deriva (q, r) y la orientación (△ si q+r es par) y replica la geometría de
 * TriangleRenderer, así el mouse (gridManager.fromCartesian) sigue coincidiendo.
 *
 * Path pixel (lado ≤ RENDER.TRIANGLE_PIXEL_PATH_MAX_SIZE): con triángulos de
 * 1–2 px hay más triángulos que píxeles. El estado de las columnas visibles se
 * sube como textura R8UI (un código por triángulo, copia de memoria por columna
 * más born/dying desde las listas) y un único triángulo que cubre el viewport
 * resuelve en el fragment shader el triángulo de cada píxel: centroide más
 * cercano de su fila, la misma regla que TriangleGridManager.fromCartesian.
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

        // Path pixel: programa, VAO vacío, textura de códigos y su copia en CPU
        this._pixProgram = null;
        this._pixVao = null;
        this._pixUniforms = null;
        this._codeTex = null;
        this._codes = null;            // Uint8Array(cols·rows), índice q·rows + r
        this._codeTexOk = false;       // la textura entra en MAX_TEXTURE_SIZE
        this._colors4 = new Float32Array(12);   // u_colors: dead, alive, born, dying

        // Región visible del contenido; las capas se ajustan cuando cambia su clave
        this._viewport = null;
        this._layersKey = '';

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
        // Opcional: sin él se usa siempre el path de instancias
        if (!this._initPixelProgram()) this._pixProgram = null;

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

        this._viewport = new VisibleViewport(this.canvas, () => this.render());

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

    /**
     * Programa del path pixel. Vértices: un triángulo que cubre el viewport
     * (gl_VertexID, sin buffers). Fragmentos: centro del píxel en coordenadas
     * del contenido → fila r = ⌊y/h⌋ → centroide más cercano entre las columnas
     * candidatas de la fila (△ si q+r par, centroide a 2h/3 del borde superior
     * de la fila; ▽ a h/3) → código de la textura → color.
     */
    _initPixelProgram() {
        const gl = this.gl;
        const vsSource = `#version 300 es
        void main() {
            vec2 v = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
            gl_Position = vec4(v * 2.0 - 1.0, 0.0, 1.0);
        }`;

        const fsSource = `#version 300 es
        precision highp float;
        precision highp int;
        precision highp usampler2D;

        uniform usampler2D u_codes;   // texel (r, q): 0 muerta, 1 viva, 2 born, 3 dying
        uniform vec2 u_offset;        // esquina del viewport en px del contenido
        uniform float u_viewH;        // alto del viewport (gl_FragCoord.y crece hacia arriba)
        uniform float u_cellSize;
        uniform ivec2 u_grid;         // columnas, filas
        uniform vec3 u_colors[4];

        out vec4 outColor;

        void main() {
            vec2 p = vec2(gl_FragCoord.x, u_viewH - gl_FragCoord.y) + u_offset;
            float h = u_cellSize * 0.8660254037844386;
            float halfW = u_cellSize * 0.5;
            int r = int(floor(p.y / h));
            float yl = p.y - float(r) * h;
            int qa = int(floor(p.x / halfW));

            int best = -1;
            float bestD = 1e30;
            for (int dq = -1; dq <= 1; dq++) {
                int q = qa + dq;
                float dx = p.x - (float(q) * halfW + halfW);
                float dy = yl - ((((q + r) & 1) == 0) ? 2.0 * h / 3.0 : h / 3.0);
                float d = dx * dx + dy * dy;
                if (d < bestD) {
                    bestD = d;
                    best = q;
                }
            }

            uint code = 0u;
            if (r >= 0 && r < u_grid.y && best >= 0 && best < u_grid.x) {
                code = texelFetch(u_codes, ivec2(r, best), 0).r;
            }
            outColor = vec4(u_colors[int(code)], 1.0);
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
            console.error('WebGL2 pixel program link error:', gl.getProgramInfoLog(program));
            gl.deleteProgram(program);
            return false;
        }
        this._pixProgram = program;
        this._pixVao = gl.createVertexArray();
        this._pixUniforms = {
            codes: gl.getUniformLocation(program, 'u_codes'),
            offset: gl.getUniformLocation(program, 'u_offset'),
            viewH: gl.getUniformLocation(program, 'u_viewH'),
            cellSize: gl.getUniformLocation(program, 'u_cellSize'),
            grid: gl.getUniformLocation(program, 'u_grid'),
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
            gl.deleteVertexArray(this._pixVao);
            gl.deleteProgram(this._pixProgram);
            gl.deleteTexture(this._codeTex);
            gl.getExtension('WEBGL_lose_context')?.loseContext();
        }
        this.gl = null;
        this._pixProgram = null;
        this._pixVao = null;
        this._codeTex = null;
        this._codeTexOk = false;
        this.program = null;
        this.vao = null;
        this.cornerBuffer = null;
        this.instanceBuffer = null;
        this._gpuCapacity = 0;
        this._glCanvas?.remove();
        this._glCanvas = null;
        this._viewport?.destroy();
        this._viewport = null;
        this._layersKey = '';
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

        // Cota inicial: todas las celdas (el llenado sin ramas escribe hasta la
        // última celda visible); con born/dying se agranda si hace falta
        this._instances = new Uint32Array(total);
        const gl = this.gl;
        gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, total * 4, gl.DYNAMIC_DRAW);
        this._gpuCapacity = total;

        this._allocCodeTexture();
    }

    /** Textura de códigos del path pixel: ancho = filas, alto = columnas (texel (r, q)). */
    _allocCodeTexture() {
        const gl = this.gl;
        if (this._codeTex) gl.deleteTexture(this._codeTex);
        this._codeTex = null;
        this._codeTexOk = false;
        if (!this._pixProgram) return;

        const cols = this.gridManager.width;
        const rows = this.gridManager.height;
        const max = gl.getParameter(gl.MAX_TEXTURE_SIZE);
        if (cols > max || rows > max) return;   // sin path pixel: instancias

        this._codes = new Uint8Array(cols * rows);
        this._codeTex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, this._codeTex);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8UI, rows, cols);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.bindTexture(gl.TEXTURE_2D, null);
        this._codeTexOk = gl.getError() === gl.NO_ERROR;
    }

    /** true si este frame se pinta por píxeles (triángulos chicos y textura disponible). */
    _usePixelPath() {
        return this._codeTexOk && this.cellSize <= AppConfig.RENDER.TRIANGLE_PIXEL_PATH_MAX_SIZE;
    }

    /** Mismas dimensiones que TriangleRenderer._resizeCanvas(). */
    _resizeCanvas() {
        const size = this.cellSize;
        const h = size * Math.sqrt(3) / 2;
        const w = Math.ceil((this.gridManager.width - 1) * (size / 2) + size);
        const hgt = Math.ceil(this.gridManager.height * h);
        this._viewport.setSize(w, hgt, this.container);
        this._syncLayers(true);
    }

    /** Ajusta el canvas WebGL a la región visible si cambió (la grilla, en su próximo dibujo). */
    _syncLayers(force = false) {
        const vp = this._viewport;
        if (!force && vp.key === this._layersKey) return;
        this._layersKey = vp.key;
        const gc = this._glCanvas;
        gc.width = Math.max(1, vp.w);
        gc.height = Math.max(1, vp.h);
        vp.place(gc);
        this.gl.viewport(0, 0, this.gl.drawingBufferWidth, this.gl.drawingBufferHeight);
        this._gridDirty = true;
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
        this._viewport.update();
        this._syncLayers();

        if (this._usePixelPath()) {
            this._renderPixel();
            if (this._gridDirty) this._drawGridOverlay();
            return;
        }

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
            gl.uniform2f(u.offset, this._viewport.x, this._viewport.y);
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
     * Path pixel: códigos de las columnas visibles a la textura y un triángulo
     * que cubre el viewport (ver _initPixelProgram).
     */
    _renderPixel() {
        const gl = this.gl;
        const gm = this.gridManager;
        const rows = gm.height;
        const grid = gm.grid;
        const codes = this._codes;
        const {q0, q1} = this._viewport.triangleRange(this.cellSize, gm.width, rows);

        // 1. Estado de las columnas visibles: copia de memoria (0 muerta, 1 viva)
        for (let q = q0; q < q1; q++) codes.set(grid[q], q * rows);

        // 2. born/dying desde las listas de cooldown
        if (this.showActivityEffect && !this.destroboscope) {
            const cooldown = this._activityCooldown;
            const lo = q0 * rows, hi = q1 * rows;
            const ages = this._activityAges;
            const cooling = this._coolingList;
            for (let k = 0; k < this._coolingLen; k++) {
                const idx = cooling[k];
                if (idx >= lo && idx < hi && ages[idx] < cooldown && codes[idx] === CODE_ALIVE) codes[idx] = CODE_BORN;
            }
            const dAges = this._dyingAges;
            const dying = this._dyingList;
            for (let k = 0; k < this._dyingLen; k++) {
                const idx = dying[k];
                if (idx >= lo && idx < hi && dAges[idx] < cooldown && codes[idx] === CODE_DEAD) codes[idx] = CODE_DYING;
            }
        }

        // 3. Subir solo el tramo de columnas visibles
        gl.bindTexture(gl.TEXTURE_2D, this._codeTex);
        if (q1 > q0) {
            gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, q0, rows, q1 - q0,
                gl.RED_INTEGER, gl.UNSIGNED_BYTE, codes, q0 * rows);
        }

        // 4. Un triángulo que cubre el viewport
        const colors = this._colors4;
        colors.set(this._rgb(this.colorDead), CODE_DEAD * 3);
        colors.set(this._rgb(this.colorAlive), CODE_ALIVE * 3);
        colors.set(this._rgb(this.colorBorn), CODE_BORN * 3);
        colors.set(this._rgb(this.colorDying), CODE_DYING * 3);

        const u = this._pixUniforms;
        gl.useProgram(this._pixProgram);
        gl.bindVertexArray(this._pixVao);
        gl.activeTexture(gl.TEXTURE0);
        gl.uniform1i(u.codes, 0);
        gl.uniform2f(u.offset, this._viewport.x, this._viewport.y);
        gl.uniform1f(u.viewH, this._glCanvas.height);
        gl.uniform1f(u.cellSize, this.cellSize);
        gl.uniform2i(u.grid, gm.width, rows);
        gl.uniform3fv(u.colors, colors);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindVertexArray(null);
        gl.bindTexture(gl.TEXTURE_2D, null);
    }

    /**
     * Llena _instances con los triángulos visibles (solo columnas y filas que
     * tocan el viewport; con zoom alto es una fracción del grid).
     *
     * 1. Vivas, color alive, recorriendo por columna sin ramas: se escribe
     *    siempre y n avanza solo si la celda está viva. Con estados aleatorios
     *    un `if` por celda fallaba la predicción la mitad de las veces.
     * 2. Actividad desde las listas de cooldown (pocas celdas), después de las
     *    vivas: en un mismo draw las instancias se rasterizan en orden, así que
     *    born pisa a la viva del mismo triángulo; dying dibuja una celda muerta.
     * @returns {number} nº de instancias
     */
    _fillInstances() {
        const gm = this.gridManager;
        const rows = gm.height;
        const grid = gm.grid;
        let out = this._instances;
        const {q0, q1, r0, r1} = this._viewport.triangleRange(this.cellSize, gm.width, rows);

        let n = 0;
        for (let q = q0; q < q1; q++) {
            const col = grid[q];
            const base = q * rows;
            for (let r = r0; r < r1; r++) {
                out[n] = (base + r) * 4;   // + COLOR_ALIVE
                n += col[r];
            }
        }
        if (!this.showActivityEffect || this.destroboscope) return n;

        const extra = this._coolingLen + this._dyingLen;
        if (n + extra > out.length) out = this._growInstances(n + extra, n);
        const cooldown = this._activityCooldown;

        const cooling = this._coolingList;
        const ages = this._activityAges;
        for (let k = 0; k < this._coolingLen; k++) {
            const idx = cooling[k];
            const q = (idx / rows) | 0;
            const r = idx - q * rows;
            // edad < cooldown y viva (una edición puede haberla matado sin pasar por la actividad)
            if (q >= q0 && q < q1 && r >= r0 && r < r1 && ages[idx] < cooldown && grid[q][r]) {
                out[n++] = idx * 4 + COLOR_BORN;
            }
        }

        const dying = this._dyingList;
        const dAges = this._dyingAges;
        for (let k = 0; k < this._dyingLen; k++) {
            const idx = dying[k];
            const q = (idx / rows) | 0;
            const r = idx - q * rows;
            if (q >= q0 && q < q1 && r >= r0 && r < r1 && dAges[idx] < cooldown && !grid[q][r]) {
                out[n++] = idx * 4 + COLOR_DYING;
            }
        }
        return n;
    }

    /**
     * Agranda el buffer de instancias (CPU y GPU) conservando las `keep` primeras.
     * Vivas + born + dying puede superar el nº de celdas.
     */
    _growInstances(needed, keep) {
        const grown = new Uint32Array(Math.ceil(needed * 1.25));
        grown.set(this._instances.subarray(0, keep));
        this._instances = grown;
        const gl = this.gl;
        gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, grown.length * 4, gl.DYNAMIC_DRAW);
        this._gpuCapacity = grown.length;
        return grown;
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
        const vp = this._viewport;
        if (oc.width !== Math.max(1, vp.w) || oc.height !== Math.max(1, vp.h)) {
            oc.width = Math.max(1, vp.w);
            oc.height = Math.max(1, vp.h);
        } else {
            this._overlayCtx.clearRect(0, 0, oc.width, oc.height);
        }
        vp.place(oc);
        strokeTriangleGrid(this._overlayCtx, vp, this.cellSize, this.gridManager.height, this.colorGrid);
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
        if (this._useFallback) return this._fallbackRenderer.getCellFromMouse(clientX, clientY);
        const {x, y} = this._viewport.toContent(clientX, clientY);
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
