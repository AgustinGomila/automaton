/**
 * volume-webgl2-renderer.js — Renderer del modo 3D: ray marching de un volumen
 * de celdas en WebGL2. El shader depende del tipo de celda del motor (cúbica,
 * piramidal o dodecaedro rómbico, ver volume-shaders.js); el resto es común.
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
 * `cut` (0..1) muestra solo una parte del volumen, para ver el interior.
 *
 * El lienzo, la cámara y la medición de GPU son de VolumeRendererBase.
 */

import {AppConfig} from '../utils/config.js';
import {VolumeRendererBase} from './volume-renderer-base.js';
import {VOLUME_FRAGMENT_SHADERS} from './volume-shaders.js';
import {decayColors, getActivePalette} from '../config/palettes.js';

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

        this.cut = 1;

        this._uploadedRevision = -1;
        this._activityValid = false;
    }

    // =========================================
    // VOLUMEN Y RENDER
    // =========================================

    /**
     * Conecta el motor: las texturas toman su tamaño y la cámara lo encuadra.
     * @param {import('../core/engines/automaton3d-engine.js').Automaton3DEngine|
     *     import('../core/engines/pyramid3d-engine.js').Pyramid3DEngine|
     *     import('../core/engines/rhombic3d-engine.js').Rhombic3DEngine} engine
     */
    setEngine(engine) {
        this._engine = engine;
        this._useCellProgram(engine.cell);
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
        const activity = this.showActivityEffect && this._activityValid;

        this._beginDraw();
        this._bindTexture(0, gl.TEXTURE_3D, this._texCur, L.uState);
        this._bindTexture(1, gl.TEXTURE_3D, this._texPrev, L.uPrev);
        this._bindTexture(2, gl.TEXTURE_2D, this._palette, L.uPalette);

        gl.uniform3i(L.uSize, e.sx, e.sy, e.sz);
        gl.uniform3i(L.uBox, Math.max(1, Math.round(this.cut * e.sx)), e.sy, e.sz);
        gl.uniform1i(L.uScheme, this.scheme);
        gl.uniform3fv(L.uColorAlive, this._rgb(this.colorAlive));
        gl.uniform3fv(L.uColorBorn, this._rgb(this.colorBorn));
        gl.uniform3fv(L.uColorDying, this._rgb(this.colorDying));
        gl.uniform1i(L.uBornOn, activity ? 1 : 0);
        // Con C > 2 la recién muerta queda en el estado 2 y ya se ve; con C = 2
        // desaparece, y solo la textura anterior la recuerda
        gl.uniform1i(L.uDiedOn, activity && e.rule.states === 2 ? 1 : 0);
        gl.uniform1f(L.uMaxNeighbors, e.maxNeighbors);
        gl.uniform1i(L.uMoore, e.maxNeighbors === 26 ? 1 : 0);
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
        this._programs = new Map();
        this._palette = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, this._palette);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 256, 1);
        this._paletteKey = '';
        this._texCur = null;
        this._texPrev = null;
    }

    /** Programa del tipo de celda; se compila la primera vez que se usa. */
    _useCellProgram(cell) {
        let entry = this._programs.get(cell);
        if (!entry) {
            this._createProgram(VOLUME_FRAGMENT_SHADERS[cell]);
            entry = {program: this._program, loc: this._loc};
            this._programs.set(cell, entry);
        }
        this._program = entry.program;
        this._loc = entry.loc;
    }

    _restoreVolume() {
        this._useCellProgram(this._engine.cell);
        this._createVolumeTextures();
    }

    _deleteResources() {
        const gl = this.gl;
        gl.deleteTexture(this._texCur);
        gl.deleteTexture(this._texPrev);
        gl.deleteTexture(this._palette);
        for (const {program} of this._programs.values()) gl.deleteProgram(program);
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
