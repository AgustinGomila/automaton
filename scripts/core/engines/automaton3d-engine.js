/**
 * automaton3d-engine.js — Motor de autómatas 3D con decaimiento, en CPU.
 *
 * Layout: volumen plano `i = x + sx·(y + sy·z)` (x más rápido). Es el orden de
 * `texSubImage3D`, así VolumeWebGL2Renderer sube `state` sin copiar ni reordenar.
 * Bordes toroidales en los tres ejes (`wrap`, por defecto) o cerrados: fuera del
 * volumen todo está muerto, y las celdas de las caras tienen menos vecinos.
 *
 * Paso incremental (idea de leddoo en TanTanDev/3d_celluar_automata): en lugar de
 * contar 26 vecinos por celda y generación, `neighbors[i]` guarda cuántos vecinos
 * en estado 1 tiene cada celda y se mantiene entre generaciones. El paso:
 *   1. recorre el volumen aplicando la regla con los conteos de la generación
 *      anterior y anota qué celdas entraron al estado 1 y cuáles salieron;
 *   2. suma 1 a los vecinos de cada nacida y resta 1 a los de cada muerta.
 * El costo es O(celdas) del recorrido, barato, más O(cambios · vecindad).
 *
 * Salteo del vacío: sin nacimiento con 0 vecinos (B0), un bloque de celdas muertas y
 * sin vecinos vivos sigue igual; se descarta leyendo `state` y `neighbors` de a 16
 * celdas (WASM) o de a una palabra de 32 bits (JS). Ver performance-optimizations.
 *
 * Los dos puntos corren en WebAssembly SIMD (automaton3d-step-wasm.js) si está
 * disponible, salvo los vecinos de las celdas de las caras, que se suman en JS. El
 * paso entero en JS es el respaldo y da el mismo resultado.
 *
 * `revision` cambia con cada mutación y `editRevision` solo con las que no son un
 * paso (siembra, limpieza, regla, tamaño): el renderer sabe así si entre dos
 * subidas hubo solo pasos, y si comparar contra el estado anterior (actividad) es
 * válido.
 */

import {Automaton3DStepWasm} from './automaton3d-step-wasm.js';
import {Cell3D, NEIGHBOR_COUNT_3D, Neighborhood3D} from '../../config/rules3d.js';

class Automaton3DEngine {
    constructor() {
        this.cell = Cell3D.CUBE;
        this.isActive = false;
        this.rule = null;
        this.generation = 0;
        this.population = 0;    // celdas no muertas (vivas + en decaimiento)
        this.lastChanges = 0;   // entradas + salidas del estado 1 en el último paso
        this.revision = 0;
        this.editRevision = 0;
        this.skipEmpty = true;  // salteo de bloques vacíos (desactivable para A/B)
        this.wrap = true;       // bordes toroidales

        this.sx = this.sy = this.sz = this.n = 0;
        this.state = null;
        this.neighbors = null;
        this._wasm = null;      // paso en WASM, dueño de los arrays; null = paso en JS
    }

    /** Celdas del volumen (para la densidad). */
    get cellCount() {
        return this.n;
    }

    get maxNeighbors() {
        return NEIGHBOR_COUNT_3D[this.rule?.neighborhood ?? Neighborhood3D.MOORE];
    }

    /**
     * @param {Object} opts
     * @param {number} opts.size — lado del volumen (cubo)
     * @param {import('../../config/rules3d.js').Rule3D} opts.rule
     * @param {boolean} [opts.wrap=true] — bordes toroidales
     */
    activate({size, rule, wrap = true}) {
        this.rule = rule;
        this.wrap = wrap;
        this.resize(size);
        this.isActive = true;
    }

    deactivate() {
        this.isActive = false;
        this.state = null;
        this.neighbors = null;
        this._changes = null;
        this._state32 = null;
        this._neighbors32 = null;
        this._wasm = null;
    }

    /** Volumen vacío de las dimensiones dadas. */
    resize(sx, sy = sx, sz = sx) {
        this.sx = sx;
        this.sy = sy;
        this.sz = sz;
        const n = sx * sy * sz;
        this.n = n;
        // En _changes van las nacidas desde el principio y las muertas desde el final:
        // entre las dos nunca superan n, así un solo buffer alcanza para el peor caso
        this._wasm = Automaton3DStepWasm.create(n);
        if (this._wasm) {
            this.state = this._wasm.state;
            this.neighbors = this._wasm.neighbors;
            this._changes = this._wasm.changes;
        } else {
            // Vistas de 32 bits para el salteo: buffers redondeados a palabras enteras
            const words = (n + 3) >>> 2;
            this._state32 = new Uint32Array(words);
            this._neighbors32 = new Uint32Array(words);
            this.state = new Uint8Array(this._state32.buffer, 0, n);
            this.neighbors = new Uint8Array(this._neighbors32.buffer, 0, n);
            this._changes = new Int32Array(n);
        }
        this._buildOffsets();
        this.generation = 0;
        this.population = 0;
        this.lastChanges = 0;
        this._edited();
    }

    /** Cambia la regla en caliente: combinar reglas sobre el mismo volumen es parte del juego. */
    setRule(rule) {
        const prev = this.rule;
        this.rule = rule;
        if (!prev || rule.neighborhood !== prev.neighborhood) {
            this._buildOffsets();
            this.recountNeighbors();
        }
        // Con menos estados, las celdas en un estado que ya no existe mueren
        const C = rule.states;
        const st = this.state;
        let pop = 0;
        for (let i = 0; i < this.n; i++) {
            if (st[i] >= C) st[i] = 0;
            if (st[i] !== 0) pop++;
        }
        this.population = pop;
        this._edited();
    }

    /**
     * Bordes toroidales o cerrados, en caliente: cambia quiénes son vecinos de las
     * celdas de las caras, así que los conteos se recalculan.
     */
    setWrap(wrap) {
        if (wrap === this.wrap) return;
        this.wrap = wrap;
        this.recountNeighbors();
        this._edited();
    }

    clear() {
        this.state.fill(0);
        this.neighbors.fill(0);
        this.generation = 0;
        this.population = 0;
        this.lastChanges = 0;
        this._edited();
    }

    /** Limpia y siembra (lo que hace "Sembrar" o Aleatorio en el modo). */
    reseed(seed, rng = Math.random) {
        this.clear();
        this.seed(seed, rng);
    }

    /**
     * Siembra una caja centrada con celdas vivas al azar (suma a lo que haya).
     * @param {{radius: number, density: number}} seed — radius: medio lado en celdas
     * @param {() => number} [rng]
     */
    seed({radius, density}, rng = Math.random) {
        const {sx, sy, sz} = this;
        const side = (size) => Math.max(1, Math.min(size, 2 * radius));
        const wx = side(sx), wy = side(sy), wz = side(sz);
        const x0 = (sx - wx) >> 1, y0 = (sy - wy) >> 1, z0 = (sz - wz) >> 1;
        const st = this.state;
        const list = this._changes;
        let count = 0;
        for (let z = z0; z < z0 + wz; z++) {
            for (let y = y0; y < y0 + wy; y++) {
                let i = x0 + sx * (y + sy * z);
                for (let x = 0; x < wx; x++, i++) {
                    if (st[i] === 0 && rng() < density) {
                        st[i] = 1;
                        list[count++] = i;
                    }
                }
            }
        }
        this.population += count;
        this._spread(list, 0, count, 1);
        this._edited();
    }

    /** Recalcula todos los conteos desde `state` (tras cambiar la vecindad). */
    recountNeighbors() {
        this.neighbors.fill(0);
        const st = this.state;
        const list = this._changes;
        let count = 0;
        for (let i = 0; i < this.n; i++) if (st[i] === 1) list[count++] = i;
        this._spread(list, 0, count, 1);
    }

    getPopulation() {
        return this.population;
    }

    getInfo() {
        return {
            cell: this.cell,
            ruleString: this.rule?.text ?? '',
            states: this.rule?.states ?? 2,
            neighborhood: this.rule?.neighborhood ?? Neighborhood3D.MOORE,
            size: this.sx,
            wrap: this.wrap
        };
    }

    /**
     * Avanza una generación.
     * @returns {number} celdas que entraron o salieron del estado 1
     */
    step() {
        const {born, diedFrom, population} = this._wasm
            ? this._wasm.scan(this.rule, this.skipEmpty && this.rule.birth[0] === 0)
            : this._scanJs();
        this._spreadChanges(0, born, 1);
        this._spreadChanges(diedFrom, this.n, -1);

        this.population += population;
        this.generation++;
        this.revision++;
        this.lastChanges = born + (this.n - diedFrom);
        return this.lastChanges;
    }

    // =========================================
    // INTERNOS
    // =========================================

    /** Aplica la regla celda por celda: respaldo de Automaton3DStepWasm.scan(), mismo resultado. */
    _scanJs() {
        const st = this.state;
        const nb = this.neighbors;
        const n = this.n;
        const {survive, birth, states: C} = this.rule;
        const dieTo = C > 2 ? 2 : 0;
        const ch = this._changes;
        const skip = this.skipEmpty && birth[0] === 0;
        const st32 = this._state32;
        const nb32 = this._neighbors32;
        const words = st32.length;
        let born = 0;
        let diedFrom = n;
        let pop = 0;

        for (let w = 0; w < words; w++) {
            if (skip && (st32[w] | nb32[w]) === 0) continue;
            const end = Math.min((w << 2) + 4, n);
            for (let i = w << 2; i < end; i++) {
                const s = st[i];
                if (s === 0) {
                    if (birth[nb[i]] !== 0) {
                        st[i] = 1;
                        ch[born++] = i;
                        pop++;
                    }
                } else if (s === 1) {
                    if (survive[nb[i]] === 0) {
                        st[i] = dieTo;
                        ch[--diedFrom] = i;
                        if (dieTo === 0) pop--;
                    }
                } else {
                    const t = s + 1;
                    if (t === C) {
                        st[i] = 0;
                        pop--;
                    } else {
                        st[i] = t;
                    }
                }
            }
        }

        return {born, diedFrom, population: pop};
    }

    /** Suma `d` a los vecinos de `_changes[from..to)`; con WASM, JS solo hace las de las caras. */
    _spreadChanges(from, to, d) {
        const end = this._wasm ? this._wasm.spread(from, to, d, this, this._rows) : to;
        this._spread(this._changes, from, end, d);
    }

    /** Mutación que no es un paso: invalida la comparación con el estado anterior. */
    _edited() {
        this.revision++;
        this.editRevision = this.revision;
    }

    _buildOffsets() {
        const {sx, sy} = this;
        const sxy = sx * sy;
        const dx = [], dy = [], dz = [], off = [];
        const moore = this.maxNeighbors === 26;
        for (let z = -1; z <= 1; z++) {
            for (let y = -1; y <= 1; y++) {
                for (let x = -1; x <= 1; x++) {
                    const manhattan = Math.abs(x) + Math.abs(y) + Math.abs(z);
                    if (manhattan === 0 || (!moore && manhattan !== 1)) continue;
                    dx.push(x);
                    dy.push(y);
                    dz.push(z);
                    off.push(x + y * sx + z * sxy);
                }
            }
        }
        // Los mismos vecinos por filas en x, para el paso en WASM
        this._rows = moore
            ? {center: 0x010001, face: 0x010101, edge: 0x010101}
            : {center: 0x010001, face: 0x000100, edge: 0};
        this._dx = Int8Array.from(dx);
        this._dy = Int8Array.from(dy);
        this._dz = Int8Array.from(dz);
        this._offsets = Int32Array.from(off);
    }

    /**
     * Suma `d` (±1) al conteo de los vecinos de cada celda de `list[from..to)`.
     * Las celdas interiores usan desplazamientos planos; las del borde envuelven
     * (toroidal) o descartan los vecinos que caen fuera (cerrado).
     */
    _spread(list, from, to, d) {
        const nb = this.neighbors;
        const off = this._offsets;
        const k = off.length;
        const {sx, sy, sz} = this;
        const sxM = sx - 1, syM = sy - 1, szM = sz - 1;
        for (let j = from; j < to; j++) {
            const i = list[j];
            const x = i % sx;
            const r = (i - x) / sx;
            const y = r % sy;
            const z = (r - y) / sy;
            if (x > 0 && x < sxM && y > 0 && y < syM && z > 0 && z < szM) {
                for (let q = 0; q < k; q++) nb[i + off[q]] += d;
            } else if (this.wrap) {
                this._spreadWrapped(x, y, z, d);
            } else {
                this._spreadBounded(x, y, z, d);
            }
        }
    }

    _spreadWrapped(x, y, z, d) {
        const nb = this.neighbors;
        const {sx, sy, sz, _dx: dx, _dy: dy, _dz: dz} = this;
        const sxy = sx * sy;
        for (let q = 0; q < dx.length; q++) {
            let xx = x + dx[q];
            let yy = y + dy[q];
            let zz = z + dz[q];
            if (xx < 0) xx += sx; else if (xx >= sx) xx -= sx;
            if (yy < 0) yy += sy; else if (yy >= sy) yy -= sy;
            if (zz < 0) zz += sz; else if (zz >= sz) zz -= sz;
            nb[xx + yy * sx + zz * sxy] += d;
        }
    }

    _spreadBounded(x, y, z, d) {
        const nb = this.neighbors;
        const {sx, sy, sz, _dx: dx, _dy: dy, _dz: dz} = this;
        const sxy = sx * sy;
        for (let q = 0; q < dx.length; q++) {
            const xx = x + dx[q];
            const yy = y + dy[q];
            const zz = z + dz[q];
            if (xx < 0 || xx >= sx || yy < 0 || yy >= sy || zz < 0 || zz >= sz) continue;
            nb[xx + yy * sx + zz * sxy] += d;
        }
    }
}

export {Automaton3DEngine};
