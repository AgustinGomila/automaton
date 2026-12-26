/**
 * volume-renderer-base.js — Base de los renderers por ray marching en WebGL2 (modo 3D
 * y Lenia 3D): lienzo propio, cámara orbital, área, pérdida de contexto, medición de
 * GPU y la API de GridRenderer que en un volumen no hace nada.
 *
 * Capas: #canvas (anfitrión) toma por CSS el tamaño del área disponible con un
 * bitmap de 1×1, y un canvas WebGL propio lo cubre y recibe los eventos de la
 * cámara (OrbitCamera): CanvasController, que escucha #canvas, no dibuja en 3D.
 *
 * Cada subclase define:
 *   _initResources()    programa y texturas fijas (también tras recuperar el contexto)
 *   _restoreVolume()    texturas del volumen tras recuperar el contexto
 *   _deleteResources()  borrar sus texturas
 *   render()
 */

import {AppConfig} from '../utils/config.js';
import {OrbitCamera} from './orbit-camera.js';

/** Triángulo que cubre la pantalla; vNdc va de -1 a 1. */
const FULLSCREEN_VERT = `#version 300 es
out vec2 vNdc;
void main() {
    // Triángulo que cubre la pantalla: (-1,-1), (3,-1), (-1,3)
    vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0;
    vNdc = p;
    gl_Position = vec4(p, 0.0, 1.0);
}`;

/** Suavizado (EMA) de los tiempos de subida y de GPU. */
const PERF_ALPHA = 0.15;

/** Hacia el sol (unitario) y hacia el cielo, en el encuadre inicial de la cámara. */
const SUN_LENGTH = Math.hypot(0.45, 0.8, 0.4);
const SUN_DIR = [0.45 / SUN_LENGTH, 0.8 / SUN_LENGTH, 0.4 / SUN_LENGTH];
const SKY_DIR = [0, 1, 0];

class VolumeRendererBase {
    /**
     * @param {Object} options
     * @param {HTMLCanvasElement} options.canvas — #canvas (anfitrión)
     * @param {HTMLElement} options.container — #canvas-container
     * @param {() => ({w: number, h: number}|null)} options.measureArea — área disponible (px)
     * @param {string} [options.colorDead] — fondo
     */
    constructor(options) {
        this.canvas = options.canvas;
        this.container = options.container;
        this.ctx = null;
        this._measureArea = options.measureArea;

        // La UI lo asigna directo como propiedad (EffectsController)
        this.colorDead = options.colorDead || AppConfig.RENDER.COLOR_DEAD;

        this._engine = null;
        this._colorCache = new Map();
        this._area = null;
        this._raf = 0;
        this._lastFrameTs = 0;
        this._lastRenderTs = 0;
        this._lost = false;
        this._perf = {uploadMs: 0, gpuMs: null};
        this._queries = [];

        this._glCanvas = document.createElement('canvas');
        this._glCanvas.style.cssText =
            'position:absolute;touch-action:none;cursor:grab;image-rendering:auto;';
        const gl = this._glCanvas.getContext('webgl2', {
            alpha: false, antialias: false, depth: false, stencil: false,
            preserveDrawingBuffer: false
        });
        if (!gl) throw new Error('WebGL2 no disponible');
        this.gl = gl;
        this._initContext();

        this._glCanvas.addEventListener('webglcontextlost', (e) => {
            e.preventDefault();
            this._lost = true;
        });
        this._glCanvas.addEventListener('webglcontextrestored', () => {
            this._lost = false;
            this._initContext();
            if (this._engine) this._restoreVolume();
            this.requestRender();
        });
        this.canvas.insertAdjacentElement('afterend', this._glCanvas);

        this.camera = new OrbitCamera(this._glCanvas, () => this.requestRender());

        // El área sigue al wrapper (ventana, paneles): sin esto, con la simulación
        // en pausa nada redibujaría al cambiar el tamaño
        const wrapper = this.container?.closest('.canvas-wrapper') ?? this.container?.parentElement;
        if (wrapper) {
            // Ajuste diferido al próximo frame: _fit() cambia el tamaño del contenedor,
            // y hacerlo dentro del callback re-dispara el observer en el mismo ciclo
            // de layout ("ResizeObserver loop completed with undelivered notifications")
            this._resizeObserver = new ResizeObserver(() => {
                if (this._fitRaf) return;
                this._fitRaf = requestAnimationFrame(() => {
                    this._fitRaf = 0;
                    if (this._fit()) this.requestRender();
                });
            });
            this._resizeObserver.observe(wrapper);
        }
        this._fit();
    }

    /** Vuelve la cámara al encuadre inicial: centro, distancia y ángulo. */
    recenter() {
        this.camera.reset();
    }

    get autoRotate() {
        return this.camera.autoRotate;
    }

    set autoRotate(on) {
        this.camera.autoRotate = on;
        this.requestRender();
    }

    /** Tamaño del lienzo en píxeles de dispositivo (reporte del overlay). */
    get viewportSize() {
        return this._glCanvas ? `${this._glCanvas.width}×${this._glCanvas.height}` : null;
    }

    /** Nombre de la GPU, si el navegador lo expone (reporte del overlay). */
    get gpuName() {
        const gl = this.gl;
        if (!gl) return null;
        const info = gl.getExtension('WEBGL_debug_renderer_info');
        return gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || null;
    }

    /** true si el navegador ofrece WebGL2 con texturas 3D. */
    static isSupported() {
        try {
            const gl = document.createElement('canvas').getContext('webgl2');
            const ok = !!gl && typeof gl.texStorage3D === 'function';
            gl?.getExtension('WEBGL_lose_context')?.loseContext();
            return ok;
        } catch {
            return false;
        }
    }

    // =========================================
    // RENDER
    // =========================================

    /**
     * Render en el próximo frame (cámara, autorrotación, tamaño). Si el bucle de
     * simulación ya renderizó en este frame, solo avanza la cámara: el próximo
     * render la muestra.
     */
    requestRender() {
        if (this._raf) return;
        this._raf = requestAnimationFrame((t) => {
            this._raf = 0;
            const dt = this._lastFrameTs ? Math.min(0.1, (t - this._lastFrameTs) / 1000) : 0;
            this.camera.update(dt);
            if (performance.now() - this._lastRenderTs > 4) this.render();
            if (this.camera.autoRotate) {
                this._lastFrameTs = t;
                this.requestRender();
            } else {
                this._lastFrameTs = 0;
            }
        });
    }

    /**
     * Tiempos propios del renderer para el overlay de rendimiento.
     * @returns {{uploadMs: number, gpuMs: number|null}}
     */
    getPerfExtras() {
        return {...this._perf};
    }

    // =========================================
    // API compatible con GridRenderer
    // =========================================

    /** Sin celdas en pantalla: un volumen no se edita con el puntero. */
    getCellFromMouse() {
        return null;
    }

    /** El tamaño lo da el área disponible, no el grid 2D. */
    resize() {
        if (this._fit()) this.requestRender();
    }

    resizeCanvas() {
        this.resize();
    }

    toggleGrid() {
        return false;
    }

    /** Sin líneas resaltadas en 3D: la caja del volumen se dibuja siempre. */
    toggleGridHighlights() {
        return false;
    }

    getConfig() {
        return undefined;
    }

    setConfig() {
    }

    // No-ops: cada render recorre el volumen entero
    resetActivity() {
    }

    markDirty() {
    }

    markDirtyIndex() {
    }

    markAllDirty() {
    }

    updateActivityAges() {
    }

    reGrid() {
    }

    setColorProvider() {
    }

    setGridManager() {
    }

    destroy() {
        if (this._raf) cancelAnimationFrame(this._raf);
        if (this._fitRaf) cancelAnimationFrame(this._fitRaf);
        this._raf = this._fitRaf = 0;
        this._resizeObserver?.disconnect();
        this._resizeObserver = null;
        this.camera?.destroy();
        this.camera = null;
        const gl = this.gl;
        if (gl && !gl.isContextLost()) {
            for (const q of this._queries) gl.deleteQuery(q);
            this._deleteResources();
            gl.deleteProgram(this._program);
            gl.deleteVertexArray(this._vao);
            // Liberar la memoria de GPU ya, sin esperar al recolector
            gl.getExtension('WEBGL_lose_context')?.loseContext();
        }
        this._queries = [];
        this._glCanvas?.remove();
        this._glCanvas = null;
        this.gl = null;
        this._engine = null;
    }

    // =========================================
    // PARA LAS SUBCLASES
    // =========================================

    /** Compila el programa (vértices: FULLSCREEN_VERT) y guarda sus uniforms en _loc. */
    _createProgram(fragmentSource) {
        const gl = this.gl;
        this._program = this._compile(FULLSCREEN_VERT, fragmentSource);
        this._loc = {};
        const n = gl.getProgramParameter(this._program, gl.ACTIVE_UNIFORMS);
        for (let i = 0; i < n; i++) {
            const name = gl.getActiveUniform(this._program, i).name;
            this._loc[name] = gl.getUniformLocation(this._program, name);
        }
    }

    /** Programa, viewport y uniforms de cámara, luz y fondo, comunes a los shaders. */
    _beginDraw() {
        const gl = this.gl;
        const L = this._loc;
        const cam = this.camera.basis();
        const {width, height} = this._glCanvas;
        const tanHalf = Math.tan(cam.fov / 2);
        gl.viewport(0, 0, width, height);
        gl.useProgram(this._program);
        gl.bindVertexArray(this._vao);
        gl.uniform3fv(L.uCamPos, cam.pos);
        gl.uniform3fv(L.uFwd, cam.fwd);
        gl.uniform3fv(L.uRight, cam.right);
        gl.uniform3fv(L.uUp, cam.up);
        gl.uniform1f(L.uTanHalf, tanHalf);
        gl.uniform1f(L.uAspect, width / height);
        gl.uniform1f(L.uPixelAngle, 2 * tanHalf / height);
        // Sol y cielo quietos en la escena: al rotar el modelo cambia la incidencia en cada cara
        gl.uniform3fv(L.uSunDir, this.camera.sceneDirection(SUN_DIR));
        gl.uniform3fv(L.uSkyDir, this.camera.sceneDirection(SKY_DIR));
        gl.uniform3fv(L.uBg, this._rgb(this.colorDead));
    }

    /** Dibuja el triángulo de pantalla completa, con su tiempo de GPU. */
    _drawFullscreen() {
        const gl = this.gl;
        const timed = this._beginTimer();
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        if (timed) gl.endQuery(this._timer.TIME_ELAPSED_EXT);
    }

    /** Liga una textura a una unidad y a su sampler. */
    _bindTexture(unit, target, texture, location) {
        const gl = this.gl;
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(target, texture);
        gl.uniform1i(location, unit);
    }

    _addUploadTime(ms) {
        this._perf.uploadMs = PERF_ALPHA * ms + (1 - PERF_ALPHA) * this._perf.uploadMs;
    }

    /** Color CSS a [r, g, b] en 0..1. */
    _rgb(css) {
        let rgb = this._colorCache.get(css);
        if (!rgb) {
            const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(css);
            if (m) {
                rgb = [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255];
            } else {
                // Cualquier otro formato CSS: resolverlo pintando 1 px
                const c = document.createElement('canvas');
                c.width = c.height = 1;
                const ctx = c.getContext('2d');
                ctx.fillStyle = css;
                ctx.fillRect(0, 0, 1, 1);
                const d = ctx.getImageData(0, 0, 1, 1).data;
                rgb = [d[0] / 255, d[1] / 255, d[2] / 255];
            }
            this._colorCache.set(css, rgb);
        }
        return rgb;
    }

    _pollTimer() {
        if (!this._timer) return;
        const gl = this.gl;
        const disjoint = gl.getParameter(this._timer.GPU_DISJOINT_EXT);
        while (this._queries.length) {
            const q = this._queries[0];
            if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
            const ms = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6;
            if (!disjoint) {
                const prev = this._perf.gpuMs;
                this._perf.gpuMs = prev === null ? ms : PERF_ALPHA * ms + (1 - PERF_ALPHA) * prev;
            }
            gl.deleteQuery(q);
            this._queries.shift();
        }
    }

    // =========================================
    // INTERNOS
    // =========================================

    _initContext() {
        const gl = this.gl;
        this._vao = gl.createVertexArray();
        this._timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
        this._queries = [];
        this._initResources();
    }

    /**
     * #canvas y su contenedor toman el área disponible por CSS (bitmap 1×1), y la
     * capa WebGL la cubre a resolución de pantalla.
     * @returns {boolean} si el área cambió
     */
    _fit() {
        const area = this._measureArea?.() ?? {w: 400, h: 400};
        if (this._area && this._area.w === area.w && this._area.h === area.h) return false;
        this._area = area;

        const host = this.canvas;
        if (host.width !== 1) host.width = 1;
        if (host.height !== 1) host.height = 1;
        host.style.width = area.w + 'px';
        host.style.height = area.h + 'px';
        if (this.container) {
            this.container.style.width = (area.w + 20) + 'px';
            this.container.style.height = (area.h + 20) + 'px';
        }

        const gc = this._glCanvas;
        gc.style.left = host.offsetLeft + 'px';
        gc.style.top = host.offsetTop + 'px';
        gc.style.width = area.w + 'px';
        gc.style.height = area.h + 'px';
        const dpr = Math.min(window.devicePixelRatio || 1, AppConfig.VOLUME.MAX_DPR);
        gc.width = Math.max(1, Math.round(area.w * dpr));
        gc.height = Math.max(1, Math.round(area.h * dpr));
        this.camera.viewportChanged();
        return true;
    }

    _beginTimer() {
        if (!this._timer || this._queries.length > 4) return false;
        const gl = this.gl;
        const q = gl.createQuery();
        gl.beginQuery(this._timer.TIME_ELAPSED_EXT, q);
        this._queries.push(q);
        return true;
    }

    _compile(vs, fs) {
        const gl = this.gl;
        const make = (type, src) => {
            const sh = gl.createShader(type);
            gl.shaderSource(sh, src);
            gl.compileShader(sh);
            if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
            return sh;
        };
        const prog = gl.createProgram();
        gl.attachShader(prog, make(gl.VERTEX_SHADER, vs));
        gl.attachShader(prog, make(gl.FRAGMENT_SHADER, fs));
        gl.linkProgram(prog);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
        return prog;
    }
}

export {VolumeRendererBase};
