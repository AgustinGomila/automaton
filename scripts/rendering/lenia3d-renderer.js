/**
 * lenia3d-renderer.js — Lenia 3D: ray marching de un campo continuo en WebGL2.
 *
 * El estado (0..255) va en una textura 3D R8 con filtro lineal y REPEAT (el mundo es
 * toroidal). Dos vistas:
 *   - Superficie: primer cruce del umbral, afinado por bisección, con la normal del
 *     gradiente. El color sale de la densidad alrededor del punto (mipmap).
 *   - Niebla: emisión y absorción a lo largo del rayo.
 * Un mapa de ocupación (máximo por bloque, calculado en el worker) saltea los bloques
 * bajo el umbral. El corte recorta la caja en x: en la cara se ve el valor de cada
 * celda. Los colores son los 256 tonos de la paleta de Lenia, los mismos del 2D.
 *
 * El lienzo, la cámara y la medición de GPU son de VolumeRendererBase.
 */

import {AppConfig} from '../utils/config.js';
import {VolumeRendererBase} from './volume-renderer-base.js';
import {getModePalette, leniaColors, PaletteMode} from '../config/mode-palettes.js';

const {BLOCK} = AppConfig.LENIA3D;

/** Vistas del campo (uniform uMode). */
const FieldView = Object.freeze({SURFACE: 0, FOG: 1});

const FRAG = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler3D;
in vec2 vNdc;
out vec4 outColor;
uniform sampler3D uVol;
uniform sampler3D uOcc;
uniform sampler2D uPalette;
uniform float uN;
uniform vec3 uOffset;        // mundo = caja + uOffset (centrar en la criatura)
uniform vec3 uCamPos, uFwd, uRight, uUp;
uniform float uTanHalf, uAspect, uPixelAngle;
uniform int uMode;           // 0 superficie, 1 niebla
uniform float uIso, uDensity, uCut;
uniform vec3 uSunDir, uSkyDir, uBg;

float vol(vec3 p) { return texture(uVol, (p + uOffset) / uN).r; }
float blurred(vec3 p, float lod) { return textureLod(uVol, (p + uOffset) / uN, lod).r; }
vec3 palette(float v) { return texture(uPalette, vec2((v * 255.0 + 0.5) / 256.0, 0.5)).rgb; }

float edgeAmount(vec3 p, vec3 hi, float fw) {
    vec3 d = min(abs(p), abs(p - hi));
    vec3 near = 1.0 - smoothstep(vec3(0.0), vec3(max(fw * 1.2, 0.02)), d);
    return clamp(near.x * near.y + near.y * near.z + near.x * near.z, 0.0, 1.0);
}

// Fin del bloque que contiene p, si todo el bloque está bajo el umbral; si no, t
float skipEmpty(vec3 p, float t, vec3 rd, vec3 inv, float threshold) {
    vec3 cell = floor((p + uOffset) / ${BLOCK}.0);
    int m = textureSize(uOcc, 0).x;
    if (texelFetch(uOcc, ((ivec3(cell) % m) + m) % m, 0).r > threshold) return t;
    vec3 bound = (cell + step(0.0, rd)) * ${BLOCK}.0 - uOffset;
    vec3 d = (bound - p) * inv;
    return t + max(min(d.x, min(d.y, d.z)), 0.0) + 0.01;
}

vec3 shade(vec3 p, vec3 rd) {
    const float e = 1.5;
    vec3 g = vec3(vol(p + vec3(e, 0, 0)) - vol(p - vec3(e, 0, 0)),
                  vol(p + vec3(0, e, 0)) - vol(p - vec3(0, e, 0)),
                  vol(p + vec3(0, 0, e)) - vol(p - vec3(0, 0, e)));
    vec3 n = length(g) > 1e-5 ? -normalize(g) : -rd;
    // Densidad alrededor: da el color y oscurece los pliegues
    vec3 base = palette(clamp(0.25 + 1.1 * blurred(p - n * 1.5, 1.0), 0.0, 1.0));
    float around = blurred(p + n * 3.0, 2.0);
    float ao = 1.0 - 0.65 * clamp(around * 1.6, 0.0, 1.0);
    float sun = max(dot(n, uSunDir), 0.0);
    float sky = 0.5 + 0.5 * dot(n, uSkyDir);
    float rim = pow(1.0 - max(dot(n, -rd), 0.0), 3.0);
    float spec = pow(max(dot(n, normalize(uSunDir - rd)), 0.0), 40.0);
    return base * (0.28 + 0.27 * sky + 0.65 * sun) * ao + (0.18 * rim + 0.22 * spec) * ao;
}

void main() {
    vec3 rd = normalize(uFwd + vNdc.x * uAspect * uTanHalf * uRight + vNdc.y * uTanHalf * uUp);
    rd = mix(rd, vec3(1e-6), lessThan(abs(rd), vec3(1e-6)));
    vec3 inv = 1.0 / rd, ro = uCamPos, hi = vec3(uCut, uN, uN);
    vec3 t0 = -ro * inv, t1 = (hi - ro) * inv;
    vec3 tmin = min(t0, t1), tmax = max(t0, t1);
    float tNear = max(max(tmin.x, tmin.y), max(tmin.z, 0.0));
    float tFar = min(min(tmax.x, tmax.y), tmax.z);
    if (tFar <= tNear) { outColor = vec4(uBg, 1.0); return; }

    vec3 back = mix(uBg, vec3(1.0), 0.02);
    back = mix(back, vec3(0.55), 0.45 * edgeAmount(ro + rd * tFar, hi, tFar * uPixelAngle));
    float front = tNear > 0.0 ? edgeAmount(ro + rd * tNear, hi, tNear * uPixelAngle) : 0.0;
    vec3 col = back;

    if (uMode == 0) {
        float t = tNear, prev = tNear;
        float v = vol(ro + rd * t);
        if (v > uIso && tNear > 0.0) {
            col = palette(v);        // cara del corte o del cubo: el valor, sin luz
        } else {
            for (int i = 0; i < 600 && t < tFar; i++) {
                vec3 p = ro + rd * t;
                float next = skipEmpty(p, t, rd, inv, uIso);
                if (next > t) { t = next; prev = t; continue; }
                if (vol(p) > uIso) {
                    float a = prev, b = t;
                    for (int k = 0; k < 6; k++) {
                        float mid = 0.5 * (a + b);
                        if (vol(ro + rd * mid) > uIso) b = mid; else a = mid;
                    }
                    col = shade(ro + rd * b, rd);
                    col = mix(col, uBg, 0.3 * clamp((b - tNear) / uN, 0.0, 1.0));
                    break;
                }
                prev = t;
                t += 0.7;
            }
        }
    } else {
        // Arranque desfasado por píxel: cambia las bandas por un grano fino
        float t = tNear + fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        float trans = 1.0;
        vec3 acc = vec3(0.0);
        for (int i = 0; i < 600 && t < tFar && trans > 0.01; i++) {
            vec3 p = ro + rd * t;
            float next = skipEmpty(p, t, rd, inv, 0.004);
            if (next > t) { t = next; continue; }
            float v = vol(p);
            float a = 1.0 - exp(-uDensity * v * v);
            acc += trans * a * palette(v);
            trans *= 1.0 - a;
            t += 1.0;
        }
        col = acc + trans * back;
    }
    outColor = vec4(mix(col, vec3(0.75), 0.2 * front), 1.0);
}`;

class Lenia3DRenderer extends VolumeRendererBase {
    /** @param {Object} options — los de VolumeRendererBase */
    constructor(options) {
        super(options);
        /**
         * mode: FieldView · iso: umbral de la superficie · density: opacidad de la
         * niebla · cut: fracción visible de la caja en x · follow: centrar en la criatura
         */
        this.view = {mode: FieldView.FOG, iso: 0.2, density: 0.25, cut: 1, follow: false};
        this._size = 0;
        this._uploadedRevision = -1;
    }

    /** @param {import('../core/engines/lenia3d-engine.js').Lenia3DEngine} engine */
    setEngine(engine) {
        this._engine = engine;
        this._uploadedRevision = -1;
    }

    render() {
        const e = this._engine;
        // Sin estado hasta la primera respuesta del worker
        if (!e?.state || this._lost) return;
        this._pollTimer();
        if (e.revision !== this._uploadedRevision) this._upload();
        this._syncPalette();
        this._draw();
        this._lastRenderTs = performance.now();
    }

    _upload() {
        const gl = this.gl;
        const {stateSize: n, state, occupancy, revision} = this._engine;
        const m = n / BLOCK;
        const t0 = performance.now();
        if (n !== this._size) this._createVolumeTextures(n);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.bindTexture(gl.TEXTURE_3D, this._texOcc);
        gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 0, m, m, m, gl.RED, gl.UNSIGNED_BYTE, occupancy);
        gl.bindTexture(gl.TEXTURE_3D, this._texVol);
        gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 0, n, n, n, gl.RED, gl.UNSIGNED_BYTE, state);
        gl.generateMipmap(gl.TEXTURE_3D);
        this._uploadedRevision = revision;
        this._addUploadTime(performance.now() - t0);
    }

    _draw() {
        const gl = this.gl;
        const L = this._loc;
        const {mode, iso, density, cut, follow} = this.view;
        const n = this._size;
        this._beginDraw();
        this._bindTexture(0, gl.TEXTURE_3D, this._texVol, L.uVol);
        this._bindTexture(1, gl.TEXTURE_3D, this._texOcc, L.uOcc);
        this._bindTexture(2, gl.TEXTURE_2D, this._palette, L.uPalette);
        gl.uniform1f(L.uN, n);
        gl.uniform3fv(L.uOffset, follow ? this._engine.center.map(c => c + 0.5 - n / 2) : [0, 0, 0]);
        gl.uniform1i(L.uMode, mode);
        gl.uniform1f(L.uIso, iso);
        // Opacidad por celda: con más celdas en la misma caja, menos por cada una
        gl.uniform1f(L.uDensity, density * 64 / n);
        gl.uniform1f(L.uCut, Math.max(0.01, cut) * n);
        this._drawFullscreen();
    }

    _syncPalette() {
        const key = getModePalette(PaletteMode.LENIA).id;
        if (key === this._paletteKey) return;
        this._paletteKey = key;
        const data = new Uint8Array(256 * 4);
        leniaColors().forEach((color, i) => {
            const [r, g, b] = this._rgb(color);
            data.set([r * 255, g * 255, b * 255, 255], i * 4);
        });
        const gl = this.gl;
        gl.bindTexture(gl.TEXTURE_2D, this._palette);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 1, gl.RGBA, gl.UNSIGNED_BYTE, data);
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
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        this._paletteKey = '';
        this._texVol = null;
        this._texOcc = null;
    }

    _restoreVolume() {
        // El próximo render las crea y vuelve a subir el último estado
        this._size = 0;
        this._uploadedRevision = -1;
    }

    _deleteResources() {
        const gl = this.gl;
        gl.deleteTexture(this._texVol);
        gl.deleteTexture(this._texOcc);
        gl.deleteTexture(this._palette);
    }

    _createVolumeTextures(n) {
        const gl = this.gl;
        gl.deleteTexture(this._texVol);
        gl.deleteTexture(this._texOcc);
        // Con mipmaps: los niveles borrosos dan el color y la oclusión de la superficie
        this._texVol = this._createTexture(n, 4, gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR);
        this._texOcc = this._createTexture(n / BLOCK, 1, gl.NEAREST, gl.NEAREST);
        this._size = n;
        this.camera.setBounds(n, n, n);
    }

    _createTexture(size, levels, minFilter, magFilter) {
        const gl = this.gl;
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_3D, texture);
        gl.texStorage3D(gl.TEXTURE_3D, levels, gl.R8, size, size, size);
        gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, minFilter);
        gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, magFilter);
        return texture;
    }
}

export {Lenia3DRenderer, FieldView};
