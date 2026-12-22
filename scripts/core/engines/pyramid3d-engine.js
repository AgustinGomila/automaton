/**
 * pyramid3d-engine.js — Motor del modo 3D con celdas piramidales, en CPU.
 *
 * Cada cubo de la red se divide en 6 pirámides cuadradas con la punta en su centro.
 * Cada una tiene 5 vecinas por cara: 4 en su cubo (todas menos la opuesta) y la que
 * comparte su base, en el cubo contiguo.
 *
 * Layout: un byte por cubo, `i = x + n·(y + n·z)` como Automaton3DEngine; el bit d es
 * la pirámide con la base hacia +x, −x, +y, −y, +z, −z (d = 0..5, la opuesta es d ^ 1).
 *
 * Paso: el estado siguiente de las 6 depende de 12 bits (las 6 propias y las 6 que las
 * miran desde los cubos contiguos), así que cuesta una lectura por cubo en una tabla de
 * 4096. Sin B0, una fila de cubos vacía entre filas vacías queda vacía y se saltea.
 *
 * Misma interfaz que Automaton3DEngine, incluidas `revision` y `editRevision`.
 */

import {Cell3D} from '../../config/rules3d.js';

/** Bits en 1 de cada valor de 6 bits. */
const POP6 = Uint8Array.from({length: 64}, (_, v) => {
    let count = 0;
    for (; v; v &= v - 1) count++;
    return count;
});

class Pyramid3DEngine {
    constructor() {
        this.cell = Cell3D.PYRAMID;
        this.maxNeighbors = 5;
        this.isActive = false;
        this.rule = null;
        this.generation = 0;
        this.population = 0;
        this.revision = 0;
        this.editRevision = 0;
        this.skipEmpty = true;  // salteo de filas vacías (desactivable para A/B)
        this.wrap = true;       // bordes toroidales

        this.sx = this.sy = this.sz = 0;
        this.state = null;
        this._table = new Uint8Array(4096);
    }

    /** Pirámides del volumen (para la densidad). */
    get cellCount() {
        return 6 * this.sx ** 3;
    }

    /**
     * @param {Object} opts
     * @param {number} opts.size — lado del volumen en cubos
     * @param {import('../../config/rules3d.js').PyramidRule} opts.rule
     * @param {boolean} [opts.wrap=true] — bordes toroidales
     */
    activate({size, rule, wrap = true}) {
        this.wrap = wrap;
        this.resize(size);
        this.setRule(rule);
        this.isActive = true;
    }

    deactivate() {
        this.isActive = false;
        this.state = this._next = null;
        this._rows = this._nextRows = null;
    }

    /** Volumen vacío de lado `size`. */
    resize(size) {
        this.sx = this.sy = this.sz = size;
        this.state = new Uint8Array(size ** 3);
        this._next = new Uint8Array(size ** 3);
        // 1 si la fila (y, z) tiene alguna pirámide viva
        this._rows = new Uint8Array(size * size);
        this._nextRows = new Uint8Array(size * size);
        this.generation = 0;
        this.population = 0;
        this._edited();
    }

    /** Cambia la regla en caliente. */
    setRule(rule) {
        this.rule = rule;
        for (let own = 0; own < 64; own++) {
            for (let facing = 0; facing < 64; facing++) {
                let out = 0;
                for (let d = 0; d < 6; d++) {
                    const notNeighbors = 3 << (d & 6);   // ella misma y su opuesta
                    const count = POP6[own & ~notNeighbors] + (facing >> d & 1);
                    out |= (own >> d & 1 ? rule.survive : rule.birth)[count] << d;
                }
                this._table[own | facing << 6] = out;
            }
        }
        this._edited();
    }

    setWrap(wrap) {
        if (wrap === this.wrap) return;
        this.wrap = wrap;
        this._edited();
    }

    clear() {
        this.state.fill(0);
        this._rows.fill(0);
        this.generation = 0;
        this.population = 0;
        this._edited();
    }

    /** Limpia y siembra (lo que hace "Sembrar" o Aleatorio en el modo). */
    reseed(seed, rng = Math.random) {
        this.clear();
        this.seed(seed, rng);
    }

    /**
     * Siembra una caja centrada con pirámides vivas al azar (suma a lo que haya). El lado
     * es impar, 2·radius − 1: con radio 1 es un solo cubo, la semilla de los cristales.
     * @param {{radius: number, density: number}} seed — radius en cubos
     * @param {() => number} [rng]
     */
    seed({radius, density}, rng = Math.random) {
        const n = this.sx, st = this.state;
        const side = Math.max(1, Math.min(n, 2 * radius - 1));
        const from = (n - side) >> 1, to = from + side;
        for (let z = from; z < to; z++) {
            for (let y = from; y < to; y++) {
                const row = y + n * z;
                for (let i = from + n * row; i < to + n * row; i++) {
                    let v = st[i];
                    this.population -= POP6[v];
                    for (let d = 0; d < 6; d++) if (rng() < density) v |= 1 << d;
                    st[i] = v;
                    this.population += POP6[v];
                    if (v !== 0) this._rows[row] = 1;
                }
            }
        }
        this._edited();
    }

    getPopulation() {
        return this.population;
    }

    getInfo() {
        return {
            cell: this.cell,
            ruleString: this.rule?.text ?? '',
            states: this.rule?.states ?? 2,
            size: this.sx,
            wrap: this.wrap
        };
    }

    /** Avanza una generación. */
    step() {
        const n = this.sx, last = n - 1;
        const {state: s, _next: o, _table: table, _rows: rows, _nextRows: nextRows, wrap} = this;
        const skip = this.skipEmpty && this.rule.birth[0] === 0;
        let pop = 0;
        for (let z = 0; z < n; z++) {
            // Desplazamiento en filas a los planos y filas contiguos; con bordes cerrados
            // queda en 0 (la propia fila) y la máscara anula lo leído
            const zp = z < last ? n : wrap ? -last * n : 0;
            const zm = z > 0 ? -n : wrap ? last * n : 0;
            for (let y = 0; y < n; y++) {
                const yp = y < last ? 1 : wrap ? -last : 0;
                const ym = y > 0 ? -1 : wrap ? last : 0;
                const row = y + n * z, from = n * row, to = from + last;
                if (skip && (rows[row] | rows[row + yp] | rows[row + ym] | rows[row + zp] | rows[row + zm]) === 0) {
                    if (nextRows[row] !== 0) {
                        o.fill(0, from, to + 1);
                        nextRows[row] = 0;
                    }
                    continue;
                }
                const mask = (yp ? 4 : 0) | (ym ? 8 : 0) | (zp ? 16 : 0) | (zm ? 32 : 0);
                const iyp = yp * n, iym = ym * n, izp = zp * n, izm = zm * n;
                let left = wrap ? s[to] : 0;
                let own = s[from];
                let any = 0;
                for (let i = from; i <= to; i++) {
                    const right = i < to ? s[i + 1] : wrap ? s[from] : 0;
                    // Bit d: la pirámide d ^ 1 del cubo contiguo hacia d
                    const facing = (right >> 1 & 1) | (left & 1) << 1 | (
                        (s[i + iyp] >> 1 & 4) | (s[i + iym] << 1 & 8) |
                        (s[i + izp] >> 1 & 16) | (s[i + izm] << 1 & 32)) & mask;
                    const v = table[own | facing << 6];
                    o[i] = v;
                    any |= v;
                    pop += POP6[v];
                    left = own;
                    own = right;
                }
                nextRows[row] = any === 0 ? 0 : 1;
            }
        }
        this.state = o;
        this._next = s;
        this._rows = nextRows;
        this._nextRows = rows;
        this.population = pop;
        this.generation++;
        this.revision++;
    }

    /** Mutación que no es un paso: invalida la comparación con el estado anterior. */
    _edited() {
        this.revision++;
        this.editRevision = this.revision;
    }
}

export {Pyramid3DEngine};
