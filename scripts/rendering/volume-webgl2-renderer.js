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
 * El lienzo, la cámara y la medición de GPU son de VolumeRendererBase.
 */

import {AppConfig} from '../utils/config.js';
import {VolumeRendererBase} from './volume-renderer-base.js';
import {decayColors, getActivePalette} from '../config/palettes.js';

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

class VolumeWebGL2Renderer extends VolumeRendererBase {
    /**
     * @param {Object} options — los de VolumeRendererBase y además:
     * @param {boolean} [options.showGrid] — borde de cada cubo
     * @param {boolean} [options.showActivityEffect]
     * @param {string} [options.colorAlive]
     * @param {string} [options.colorBorn]
     * @param {string} [options.colorDying]
     */
    constructor(options) {
        super(options);

        this.showGrid = options.showGrid ?? AppConfig.GRID.DEFAULT_SHOW_GRID;
        this.showActivityEffect = options.showActivityEffect !== false;

        // Colores — la UI los asigna directo como propiedades (EffectsController)
        this.colorAlive = options.colorAlive || AppConfig.RENDER.COLOR_ALIVE;
        this.colorBorn = options.colorBorn || AppConfig.RENDER.COLOR_BORN;
        this.colorDying = options.colorDying || AppConfig.RENDER.COLOR_DYING;

        this.scheme = VolumeColorScheme.STATE;
        this.occlusion = AppConfig.VOLUME.DEFAULT_OCCLUSION;

        this._uploadedRevision = -1;
        this._activityValid = false;
    }

    // =========================================
    // VOLUMEN Y RENDER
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

    render() {
        const e = this._engine;
        if (!e?.state || this._lost || !this._texCur) return;
        this._pollTimer();
        if (e.revision !== this._uploadedRevision) this._upload();
        this._syncPalette();
        this._draw();
        this._lastRenderTs = performance.now();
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
        this._addUploadTime(performance.now() - t0);
    }

    _draw() {
        const gl = this.gl;
        const L = this._loc;
        const e = this._engine;
        const maxNeighbors = e.rule.neighborhood === 'VN' ? 6 : 26;
        const activity = this.showActivityEffect && this._activityValid;

        this._beginDraw();
        this._bindTexture(0, gl.TEXTURE_3D, this._texCur, L.uState);
        this._bindTexture(1, gl.TEXTURE_3D, this._texPrev, L.uPrev);
        this._bindTexture(2, gl.TEXTURE_2D, this._palette, L.uPalette);

        gl.uniform3i(L.uSize, e.sx, e.sy, e.sz);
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
        this._drawFullscreen();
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
    // API compatible con GridRenderer
    // =========================================

    /** Grilla (G): borde de cada cubo. */
    toggleGrid() {
        this.showGrid = !this.showGrid;
        return this.showGrid;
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

    // =========================================
    // RECURSOS
    // =========================================

    _initResources() {
        const gl = this.gl;
        this._createProgram(FRAG);
        this._palette = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, this._palette);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 256, 1);
        this._paletteKey = '';
        this._texCur = null;
        this._texPrev = null;
    }

    _restoreVolume() {
        this._createVolumeTextures();
    }

    _deleteResources() {
        const gl = this.gl;
        gl.deleteTexture(this._texCur);
        gl.deleteTexture(this._texPrev);
        gl.deleteTexture(this._palette);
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
}

export {VolumeWebGL2Renderer, VolumeColorScheme};
