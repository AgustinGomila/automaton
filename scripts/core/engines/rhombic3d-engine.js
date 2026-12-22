/**
 * rhombic3d-engine.js — Motor del modo 3D con dodecaedros rómbicos, en CPU.
 *
 * Red cúbica centrada en las caras (esferas apiladas de forma compacta): las celdas son
 * los puntos enteros con x+y+z par, y cada una tiene 12 vecinas por cara, en (±1, ±1, 0)
 * y sus permutaciones.
 *
 * Reusa el paso incremental de Automaton3DEngine sobre el volumen denso n³, con la mitad
 * de los puntos sin usar: los impares nunca tienen vecinas vivas, así que sin B0 (que
 * parseRhombicRule rechaza) quedan muertos y el salteo del vacío los descarta. El lado
 * es par, para que la paridad se conserve al dar la vuelta en los bordes toroidales.
 *
 * Además de la caja o bola al azar, siembra naves: una sola o una flota.
 */

import {Automaton3DEngine} from './automaton3d-engine.js';
import {Cell3D, Seed3D} from '../../config/rules3d.js';

/** Lado de la región que ocupa cada nave de una flota, con lugar para que viajen. */
const FLEET_SPACING = 12;

/** Lado de la caja que contiene cualquier nave de los ejemplos. */
const SHIP_EXTENT = 7;

class Rhombic3DEngine extends Automaton3DEngine {
    constructor() {
        super();
        this.cell = Cell3D.RHOMBIC;
    }

    get cellCount() {
        return this.n / 2;
    }

    get maxNeighbors() {
        return 12;
    }

    /**
     * Suma células a lo que haya: una bola al azar (radio 1 = una celda, 2 = ella y sus
     * 12 vecinas), una nave o una flota.
     * @param {Object} seed
     * @param {string} [seed.kind] — Seed3D
     * @param {number} seed.radius
     * @param {number} seed.density
     * @param {number[][]} [seed.ship] — [x, y, z, estado] de cada celda de la nave
     * @param {() => number} [rng]
     */
    seed({kind = Seed3D.RANDOM, radius, density, ship}, rng = Math.random) {
        if (ship && kind === Seed3D.SHIP) this.place(ship.map(([x, y, z, s]) => [x - 2, y - 2, z, s]));
        else if (ship && kind === Seed3D.FLEET) this.place(this._fleet(ship, rng));
        else this.place(this._ball(radius, density, rng));
    }

    /**
     * Pone células en posiciones relativas al centro, con su estado.
     * @param {number[][]} cells — [x, y, z, estado] con x+y+z par
     */
    place(cells) {
        const n = this.sx;
        const c = n >> 1;
        const cx = c + (3 * c & 1);   // centro en un punto par
        const wrap = (v) => (v % n + n) % n;
        const alive = this._changes;
        let count = 0;
        for (const [x, y, z, s = 1] of cells) {
            const i = wrap(cx + x) + n * (wrap(c + y) + n * wrap(c + z));
            // Con menos estados que los de la nave, los que no existen no se ponen
            if (this.state[i] !== 0 || s >= this.rule.states) continue;
            this.state[i] = s;
            this.population++;
            if (s === 1) alive[count++] = i;
        }
        this._spread(alive, 0, count, 1);
        this._edited();
    }

    // =========================================
    // INTERNOS
    // =========================================

    _ball(radius, density, rng) {
        const r = Math.min(radius, this.sx >> 1);
        const cells = [];
        for (let z = -r; z <= r; z++) {
            for (let y = -r; y <= r; y++) {
                for (let x = -r; x <= r; x++) {
                    if (((x + y + z) & 1) !== 0 || Math.hypot(x, y, z) >= r) continue;
                    if (rng() < density) cells.push([x, y, z]);
                }
            }
        }
        return cells;
    }

    /** Una nave por región de FLEET_SPACING³, en lugar y dirección al azar. */
    _fleet(ship, rng) {
        const n = this.sx;
        const perSide = Math.floor(n / FLEET_SPACING);
        const spacing = n / perSide;
        const at = (k) => Math.round(k * spacing + rng() * (spacing - SHIP_EXTENT)) - (n >> 1);
        const cells = [];
        for (let k = 0; k < perSide ** 3; k++) {
            const origin = [at(k % perSide), at(Math.floor(k / perSide) % perSide), at(Math.floor(k / perSide ** 2))];
            if (((origin[0] + origin[1] + origin[2]) & 1) !== 0) origin[0]++;
            // Una de las 48 orientaciones del cubo, que dejan la red igual
            const axes = [0, 1, 2];
            for (let i = 2; i > 0; i--) {
                const j = Math.floor(rng() * (i + 1));
                [axes[i], axes[j]] = [axes[j], axes[i]];
            }
            const sign = axes.map(() => rng() < 0.5 ? -1 : 1);
            for (const cell of ship) {
                cells.push([...axes.map((axis, i) => origin[i] + sign[i] * cell[axis]), cell[3]]);
            }
        }
        return cells;
    }

    _buildOffsets() {
        const dirs = [];
        for (const a of [-1, 1]) for (const b of [-1, 1]) dirs.push([a, b, 0], [a, 0, b], [0, a, b]);
        this._rows = {center: 0, face: 0x010001, edge: 0x000100};
        this._dx = Int8Array.from(dirs, d => d[0]);
        this._dy = Int8Array.from(dirs, d => d[1]);
        this._dz = Int8Array.from(dirs, d => d[2]);
        this._offsets = Int32Array.from(dirs, ([x, y, z]) => x + this.sx * (y + this.sy * z));
    }
}

export {Rhombic3DEngine};
