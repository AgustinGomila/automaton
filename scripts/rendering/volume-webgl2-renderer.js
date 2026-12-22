/**
 * volume-webgl2-renderer.js — Renderer del modo 3D: ray marching de un volumen
 * de celdas en WebGL2.
 *
 * Estado: dos texturas 3D enteras (`R8UI`: 0 muerta, 1 viva, 2..C-1 en
 * decaimiento) que se alternan. Cada subida va a la textura más vieja, así la otra
 * queda con el estado de la subida anterior y el shader distingue las celdas que
 * nacieron o murieron (efecto de actividad) sin subir nada más. Se suben enteras
 * con `texSubImage3D`, en el layout del motor (`i = x + sx·(y + sy·z)`), sin copia.
 * Los vecinos vivos de la celda impactada (oclusión y color "vecinos") se cuentan
 * en el shader: 26 lecturas por píxel cuestan menos que subir otro volumen.
 *
 * Un triángulo de pantalla completa lanza un rayo por píxel: se intersecta con la
 * caja del volumen y se recorre celda a celda con DDA (Amanatides–Woo) hasta la
 * primera celda no muerta. El costo depende de los píxeles y del vacío atravesado,
 * no de la población; si la cámara entra a la caja, el rayo arranca en ella.
 *
 * Cosmética compartida con el resto de los modos (panel "Efectos"): fondo =
 * colorDead, viva = colorAlive, nacida = colorBorn, recién muerta = colorDying, y
 * los estados de decaimiento con la rampa de la paleta activa (config/palettes.js),
 * la misma de Generations. EffectsController asigna los colores como propiedades,
 * igual que en los demás renderers. El borde de cada cubo (`showGrid`) es una
 * opción del modo 3D, apagada por defecto.
 *
 * Capas: #canvas (anfitrión) toma por CSS el tamaño del área disponible con un
 * bitmap de 1×1, y un canvas WebGL propio lo cubre y recibe los eventos de la
 * cámara (OrbitCamera): CanvasController, que escucha #canvas, no dibuja en 3D.
 */

import {AppConfig} from '../utils/config.js';
import {OrbitCamera} from './orbit-camera.js';
import {decayColors, getActivePalette} from '../config/palettes.js';

const VERT = `#version 300 es
out vec2 vNdc;
void main() {
    // Triángulo que cubre la pantalla: (-1,-1), (3,-1), (-1,3)
    vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0;
    vNdc = p;
    gl_Position = vec4(p, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler3D;

in vec2 vNdc;
out vec4 outColor;

uniform usampler3D uState;
uniform usampler3D uPrev;        // estado de la subida anterior (actividad)
uniform sampler2D uPalette;      // 256×1: rgb = color por estado, a = brillo por estado
uniform ivec3 uSize;
uniform vec3 uCamPos;
uniform vec3 uFwd;
uniform vec3 uRight;
uniform vec3 uUp;
uniform float uTanHalf;
uniform float uAspect;
uniform float uPixelAngle;       // radianes por píxel (vertical)
uniform int uScheme;             // 0 estado, 1 distancia al centro, 2 vecinos
uniform vec3 uColorAlive;
uniform vec3 uColorBorn;
uniform vec3 uColorDying;
uniform bool uBornOn;            // colorear las celdas que nacieron
uniform bool uDiedOn;            // mostrar las que murieron (C = 2: no dejan estado)
uniform float uMaxNeighbors;
uniform bool uMoore;
uniform bool uWrap;              // bordes toroidales (si no, fuera del volumen está muerto)
uniform float uOcclusion;
uniform float uBorder;           // 0 = sin borde de cubo
uniform vec3 uSunDir;
uniform vec3 uBg;

// Vecinos vivos de v con los bordes del motor (toroidales o cerrados)
float aliveNeighbors(ivec3 v) {
    int c = 0;
    for (int dz = -1; dz <= 1; dz++)
    for (int dy = -1; dy <= 1; dy++)
    for (int dx = -1; dx <= 1; dx++) {
        int m = abs(dx) + abs(dy) + abs(dz);
        if (m == 0 || (!uMoore && m != 1)) continue;
        ivec3 q = v + ivec3(dx, dy, dz);
        if (uWrap) q = (q + uSize) % uSize;
        else if (any(lessThan(q, ivec3(0))) || any(greaterThanEqual(q, uSize))) continue;
        if (texelFetch(uState, q, 0).r == 1u) c++;
    }
    return float(c);
}

// Cuánto cae el punto sobre una arista de la caja (dos caras a la vez)
float edgeAmount(vec3 p, float fw) {
    vec3 d = min(abs(p), abs(p - vec3(uSize)));
    vec3 near = 1.0 - smoothstep(vec3(0.0), vec3(max(fw * 1.2, 0.02)), d);
    return clamp(near.x * near.y + near.y * near.z + near.x * near.z, 0.0, 1.0);
}

void main() {
    vec3 rd = normalize(uFwd + vNdc.x * uAspect * uTanHalf * uRight + vNdc.y * uTanHalf * uUp);
    // Sin componentes nulas: 1/0 no está definido en GLSL ES
    rd = mix(rd, vec3(1e-6), lessThan(abs(rd), vec3(1e-6)));
    vec3 inv = 1.0 / rd;
    vec3 ro = uCamPos;
    vec3 size = vec3(uSize);

    vec3 t0 = -ro * inv;
    vec3 t1 = (size - ro) * inv;
    vec3 tmin = min(t0, t1);
    vec3 tmax = max(t0, t1);
    float tNear = max(max(tmin.x, tmin.y), tmin.z);
    float tFar = min(min(tmax.x, tmax.y), tmax.z);

    if (tFar <= max(tNear, 0.0)) {
        outColor = vec4(uBg, 1.0);
        return;
    }

    float tStart = max(tNear, 0.0);
    int axis = -1;
    if (tNear > 0.0) axis = tNear == tmin.x ? 0 : (tNear == tmin.y ? 1 : 2);

    vec3 p = ro + rd * tStart;
    float entryEdge = tNear > 0.0 ? edgeAmount(p, tStart * uPixelAngle) : 0.0;

    ivec3 v = clamp(ivec3(floor(p + rd * 1e-4)), ivec3(0), uSize - 1);
    ivec3 stp = ivec3(sign(rd));
    vec3 tDelta = abs(inv);
    vec3 tMaxV = (vec3(v) + max(vec3(stp), 0.0) - ro) * inv;
    float tHit = tStart;
    int maxSteps = uSize.x + uSize.y + uSize.z;

    for (int i = 0; i < maxSteps; i++) {
        uint s = texelFetch(uState, v, 0).r;
        int kind = 0;   // 1 nacida, 2 recién muerta
        if (s == 0u) {
            if (uDiedOn && texelFetch(uPrev, v, 0).r == 1u) kind = 2;
        } else if (s == 1u && uBornOn && texelFetch(uPrev, v, 0).r == 0u) {
            kind = 1;
        }

        if (s != 0u || kind == 2) {
            vec3 n = axis < 0 ? -rd : vec3(0.0);
            if (axis == 0) n.x = -float(stp.x);
            else if (axis == 1) n.y = -float(stp.y);
            else if (axis == 2) n.z = -float(stp.z);

            float nb = aliveNeighbors(v);
            vec4 pal = texelFetch(uPalette, ivec2(int(s), 0), 0);
            vec3 base;
            if (kind == 1) {
                base = uColorBorn;
            } else if (kind == 2) {
                base = uColorDying;
            } else if (uScheme == 0) {
                base = pal.rgb;
            } else if (uScheme == 1) {
                vec3 c = vec3(v) + 0.5 - size * 0.5;
                float dist = clamp(length(c) / (0.5 * max(size.x, max(size.y, size.z))), 0.0, 1.0);
                base = mix(uColorAlive, uColorDying, dist) * pal.a;
            } else {
                base = mix(uColorAlive, uColorDying, nb / uMaxNeighbors) * pal.a;
            }

            float sun = max(dot(n, uSunDir), 0.0);
            float sky = 0.5 + 0.5 * n.y;
            float light = 0.30 + 0.22 * sky + 0.62 * sun;
            float ao = 1.0 - uOcclusion * nb / uMaxNeighbors;
            vec3 col = base * light * ao;

            if (uBorder > 0.0 && axis >= 0) {
                vec3 h = ro + rd * tHit - vec3(v);
                vec3 e3 = min(h, 1.0 - h);
                if (axis == 0) e3.x = 1.0; else if (axis == 1) e3.y = 1.0; else e3.z = 1.0;
                float e = min(e3.x, min(e3.y, e3.z));
                float fw = tHit * uPixelAngle;
                float line = 1.0 - smoothstep(uBorder, uBorder + fw, e);
                float fade = 1.0 - smoothstep(0.12, 0.35, fw);   // sin moiré en cubos chicos
                col *= 1.0 - 0.45 * line * fade;
            }

            // Profundidad: lo más lejano se acerca levemente al fondo
            float depth = clamp((tHit - tStart) / max(size.x, max(size.y, size.z)), 0.0, 1.0);
            col = mix(col, uBg, 0.25 * depth);
            // Arista delantera de la caja sobre las celdas: tenue, para no cortar el cuerpo
            col = mix(col, vec3(0.75), 0.18 * entryEdge);
            outColor = vec4(col, 1.0);
            return;
        }
        if (tMaxV.x < tMaxV.y && tMaxV.x < tMaxV.z) {
            v.x += stp.x; tHit = tMaxV.x; tMaxV.x += tDelta.x; axis = 0;
        } else if (tMaxV.y < tMaxV.z) {
            v.y += stp.y; tHit = tMaxV.y; tMaxV.y += tDelta.y; axis = 1;
        } else {
            v.z += stp.z; tHit = tMaxV.z; tMaxV.z += tDelta.z; axis = 2;
        }
        if (any(lessThan(v, ivec3(0))) || any(greaterThanEqual(v, uSize))) break;
    }

    // Sin celdas: el interior de la caja apenas más claro que el fondo, y sus aristas
    vec3 col = mix(uBg, vec3(1.0), 0.025);
    float exitEdge = edgeAmount(ro + rd * tFar, tFar * uPixelAngle);
    col = mix(col, vec3(0.55), 0.5 * max(entryEdge, exitEdge * 0.6));
    outColor = vec4(col, 1.0);
}`;

/** Esquemas de color del modo 3D. */
const VolumeColorScheme = Object.freeze({
    STATE: 0,
    DISTANCE: 1,
    NEIGHBORS: 2,
});

/** Suavizado de los tiempos del overlay de rendimiento (mismo que _debugTiming). */
const PERF_ALPHA = 0.15;

class VolumeWebGL2Renderer {
    /**
     * @param {Object} options
     * @param {HTMLCanvasElement} options.canvas — #canvas (anfitrión)
     * @param {HTMLElement} options.container — #canvas-container
     * @param {() => ({w: number, h: number}|null)} options.measureArea — área disponible (px)
     * @param {boolean} [options.showGrid] — borde de cada cubo
     * @param {boolean} [options.showActivityEffect]
     * @param {string} [options.colorDead]
     * @param {string} [options.colorAlive]
     * @param {string} [options.colorBorn]
     * @param {string} [options.colorDying]
     */
    constructor(options) {
        this.canvas = options.canvas;
        this.container = options.container;
        this.ctx = null;
        this._measureArea = options.measureArea;

        this.showGrid = options.showGrid ?? AppConfig.GRID.DEFAULT_SHOW_GRID;
        this.showActivityEffect = options.showActivityEffect !== false;

        // Colores — la UI los asigna directo como propiedades (EffectsController)
        this.colorDead = options.colorDead || AppConfig.RENDER.COLOR_DEAD;
        this.colorAlive = options.colorAlive || AppConfig.RENDER.COLOR_ALIVE;
        this.colorBorn = options.colorBorn || AppConfig.RENDER.COLOR_BORN;
        this.colorDying = options.colorDying || AppConfig.RENDER.COLOR_DYING;

        this.scheme = VolumeColorScheme.STATE;
        this.occlusion = AppConfig.VOLUME.DEFAULT_OCCLUSION;

        this._engine = null;
        this._uploadedRevision = -1;
        this._activityValid = false;
        this._paletteKey = '';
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
        this._initResources();

        this._glCanvas.addEventListener('webglcontextlost', (e) => {
            e.preventDefault();
            this._lost = true;
        });
        this._glCanvas.addEventListener('webglcontextrestored', () => {
            this._lost = false;
            this._initResources();
            if (this._engine) this._createVolumeTextures();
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

    get autoRotate() {
        return this.camera.autoRotate;
    }

    // =========================================
    // VOLUMEN Y VISTA
    // =========================================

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

    /** true si el navegador ofrece WebGL2 con texturas 3D enteras. */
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
     * Conecta el motor: las texturas toman su tamaño y la cámara lo encuadra.
     * @param {import('../core/engines/automaton3d-engine.js').Automaton3DEngine} engine
     */
    setEngine(engine) {
        this._engine = engine;
        this._createVolumeTextures();
        this.camera.setBounds(engine.sx, engine.sy, engine.sz);
    }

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

    render() {
        const e = this._engine;
        if (!e?.state || this._lost || !this._texCur) return;
        this._pollTimer();
        if (e.revision !== this._uploadedRevision) this._upload();
        this._syncPalette();
        this._draw();
        this._lastRenderTs = performance.now();
    }

    /**
     * Tiempos propios del modo para el overlay de rendimiento.
     * @returns {{uploadMs: number, gpuMs: number|null}}
     */
    getPerfExtras() {
        return {...this._perf};
    }

    _upload() {
        const e = this._engine;
        const gl = this.gl;
        const t0 = performance.now();
        // Solo pasos desde la subida anterior: la textura vieja pasa a ser "la
        // anterior" y la actividad es válida. Con una edición en el medio (siembra,
        // limpieza, regla) la comparación mostraría la edición como actividad.
        const stepsOnly = this._uploadedRevision >= 0 && e.editRevision <= this._uploadedRevision;
        if (stepsOnly) [this._texCur, this._texPrev] = [this._texPrev, this._texCur];
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.bindTexture(gl.TEXTURE_3D, this._texCur);
        gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 0, e.sx, e.sy, e.sz, gl.RED_INTEGER, gl.UNSIGNED_BYTE, e.state);
        this._activityValid = stepsOnly;
        this._uploadedRevision = e.revision;
        const ms = performance.now() - t0;
        this._perf.uploadMs = PERF_ALPHA * ms + (1 - PERF_ALPHA) * this._perf.uploadMs;
    }

    _draw() {
        const gl = this.gl;
        const L = this._loc;
        const e = this._engine;
        const cam = this.camera.basis();
        const {width, height} = this._glCanvas;
        const maxNeighbors = e.rule.neighborhood === 'VN' ? 6 : 26;
        const activity = this.showActivityEffect && this._activityValid;

        gl.viewport(0, 0, width, height);
        gl.useProgram(this._program);
        gl.bindVertexArray(this._vao);

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_3D, this._texCur);
        gl.uniform1i(L.uState, 0);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_3D, this._texPrev);
        gl.uniform1i(L.uPrev, 1);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, this._palette);
        gl.uniform1i(L.uPalette, 2);

        const tanHalf = Math.tan(cam.fov / 2);
        gl.uniform3i(L.uSize, e.sx, e.sy, e.sz);
        gl.uniform3fv(L.uCamPos, cam.pos);
        gl.uniform3fv(L.uFwd, cam.fwd);
        gl.uniform3fv(L.uRight, cam.right);
        gl.uniform3fv(L.uUp, cam.up);
        gl.uniform1f(L.uTanHalf, tanHalf);
        gl.uniform1f(L.uAspect, width / height);
        gl.uniform1f(L.uPixelAngle, 2 * tanHalf / height);
        gl.uniform1i(L.uScheme, this.scheme);
        gl.uniform3fv(L.uColorAlive, this._rgb(this.colorAlive));
        gl.uniform3fv(L.uColorBorn, this._rgb(this.colorBorn));
        gl.uniform3fv(L.uColorDying, this._rgb(this.colorDying));
        gl.uniform1i(L.uBornOn, activity ? 1 : 0);
        // Con C > 2 la recién muerta queda en el estado 2 y ya se ve; con C = 2
        // desaparece, y solo la textura anterior la recuerda
        gl.uniform1i(L.uDiedOn, activity && e.rule.states === 2 ? 1 : 0);
        gl.uniform1f(L.uMaxNeighbors, maxNeighbors);
        gl.uniform1i(L.uMoore, maxNeighbors === 26 ? 1 : 0);
        gl.uniform1i(L.uWrap, e.wrap ? 1 : 0);
        gl.uniform1f(L.uOcclusion, this.occlusion);
        gl.uniform1f(L.uBorder, this.showGrid ? AppConfig.VOLUME.BORDER_WIDTH : 0);
        const sun = [0.45, 0.8, 0.4];
        const len = Math.hypot(...sun);
        gl.uniform3f(L.uSunDir, sun[0] / len, sun[1] / len, sun[2] / len);
        gl.uniform3fv(L.uBg, this._rgb(this.colorDead));

        const timed = this._beginTimer();
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        if (timed) gl.endQuery(this._timer.TIME_ELAPSED_EXT);
    }

    /**
     * Paleta por estado: viva = colorAlive; decaimiento 2..C-1 con la rampa de la
     * paleta activa, la misma que usa Generations en 2D. El alfa es el brillo por
     * estado que usan los esquemas de distancia y vecinos.
     */
    _syncPalette() {
        const states = this._engine.rule.states;
        const decayStops = getActivePalette().decay;
        const key = `${this.colorAlive}|${decayStops.join()}|${states}`;
        if (key === this._paletteKey) return;
        this._paletteKey = key;
        const alive = this._rgb(this.colorAlive);
        const decay = decayColors(Math.max(0, states - 2)).map(c => this._rgb(c));
        const data = new Uint8Array(256 * 4);
        for (let s = 1; s < states; s++) {
            let rgb = alive;
            let bright = 1;
            if (s > 1) {
                const t = states > 3 ? (s - 2) / (states - 3) : 0;
                rgb = decay[s - 2];
                bright = 0.8 - 0.45 * t;
            }
            data.set([rgb[0] * 255, rgb[1] * 255, rgb[2] * 255, bright * 255], s * 4);
        }
        const gl = this.gl;
        gl.bindTexture(gl.TEXTURE_2D, this._palette);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 1, gl.RGBA, gl.UNSIGNED_BYTE, data);
    }

    // =========================================
    // TAMAÑO
    // =========================================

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
        return true;
    }

    // =========================================
    // API compatible con GridRenderer
    // =========================================

    /** Grilla (G): borde de cada cubo. */
    toggleGrid() {
        this.showGrid = !this.showGrid;
        return this.showGrid;
    }

    /** Sin líneas resaltadas en 3D: la caja del volumen se dibuja siempre. */
    toggleGridHighlights() {
        return false;
    }

    getConfig(key) {
        if (key === 'showGrid') return this.showGrid;
        if (key === 'showActivityEffect') return this.showActivityEffect;
        return undefined;
    }

    setConfig(key, value) {
        if (key === 'showGrid') this.showGrid = value;
        else if (key === 'showActivityEffect') this.showActivityEffect = value;
    }

    /** La próxima comparación con el estado anterior no es válida (edición). */
    resetActivity() {
        this._activityValid = false;
    }

    /** Sin celdas en pantalla: el modo 3D no se edita con el puntero. */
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

    // No-ops: cada render recorre el volumen entero; la actividad sale de la textura anterior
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
            gl.deleteTexture(this._texCur);
            gl.deleteTexture(this._texPrev);
            gl.deleteTexture(this._palette);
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
    // INTERNOS
    // =========================================

    _initResources() {
        const gl = this.gl;
        this._program = this._compile(VERT, FRAG);
        this._loc = {};
        const n = gl.getProgramParameter(this._program, gl.ACTIVE_UNIFORMS);
        for (let i = 0; i < n; i++) {
            const name = gl.getActiveUniform(this._program, i).name;
            this._loc[name] = gl.getUniformLocation(this._program, name);
        }
        this._vao = gl.createVertexArray();
        this._palette = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, this._palette);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 256, 1);
        this._paletteKey = '';
        this._texCur = null;
        this._texPrev = null;
        this._timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
        this._queries = [];
    }

    _createVolumeTextures() {
        const gl = this.gl;
        const {sx, sy, sz} = this._engine;
        const max = gl.getParameter(gl.MAX_3D_TEXTURE_SIZE);
        if (Math.max(sx, sy, sz) > max) throw new Error(`Volumen mayor que MAX_3D_TEXTURE_SIZE (${max})`);
        gl.deleteTexture(this._texCur);
        gl.deleteTexture(this._texPrev);
        this._texCur = this._createVolumeTexture(sx, sy, sz);
        this._texPrev = this._createVolumeTexture(sx, sy, sz);
        this._uploadedRevision = -1;
        this._activityValid = false;
    }

    _createVolumeTexture(sx, sy, sz) {
        const gl = this.gl;
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_3D, tex);
        // Las texturas enteras exigen NEAREST
        gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texStorage3D(gl.TEXTURE_3D, 1, gl.R8UI, sx, sy, sz);
        return tex;
    }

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

    _beginTimer() {
        if (!this._timer || this._queries.length > 4) return false;
        const gl = this.gl;
        const q = gl.createQuery();
        gl.beginQuery(this._timer.TIME_ELAPSED_EXT, q);
        this._queries.push(q);
        return true;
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

export {VolumeWebGL2Renderer, VolumeColorScheme};
