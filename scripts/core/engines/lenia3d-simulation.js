/**
 * Lenia3DSimulation — Cálculo de Lenia 3D: la regla de LeniaEngine con núcleo
 * esférico en un cubo toroidal n³. Corre en lenia3d-worker.js; el hilo principal lo
 * maneja con Lenia3DEngine.
 *
 * Estado float64 (las especies son sensibles a la precisión), i = x + n·(y + n·z).
 *
 * Salteo del vacío: `_live` marca qué filas en x pueden tener masa. Si en el vacío el
 * crecimiento es negativo, una fila sin masa a menos de R sigue en 0: el paso solo
 * transforma las filas con masa y actualiza las que están a su alcance. El resultado es
 * el mismo que recorriendo el mundo entero.
 */

import {RealConv3D} from '../fft-convolution-3d.js';
import {KERNEL_CORES} from '../../config/lenia-rules.js';
import {AppConfig} from '../../utils/config.js';

const {BLOCK} = AppConfig.LENIA3D;

class Lenia3DSimulation {
    /**
     * @param {number} n — lado del cubo (potencia de 2)
     * @param {Object} params — de normalizeParams/parseLeniaRule
     */
    constructor(n, params) {
        this.n = n;
        this.A = new Float64Array(n ** 3);
        this.generation = 0;
        this.params = null;
        this._U = new Float64Array(n ** 3);
        /** Por fila (y + n·z): 1 si puede tener masa. Quien escriba en A la marca. */
        this._live = new Uint8Array(n * n);
        this._reach = new Uint8Array(n * n);
        this._reachY = new Uint8Array(n * n);
        this._conv = new RealConv3D(n);
        this._kernel = null;
        this.setParams(params);
    }

    /** Cambia la regla sin tocar el estado; el núcleo se rearma solo si es otro. */
    setParams(params) {
        const old = this.params;
        this.params = params;
        if (old && old.R === params.R && old.kn === params.kn && old.bText === params.bText) return;
        const {R, b, kn} = params, n = this.n, B = b.length, core = KERNEL_CORES[kn];
        const k = new Float64Array(n ** 3);
        let sum = 0;
        for (let dz = -R; dz <= R; dz++) {
            for (let dy = -R; dy <= R; dy++) {
                for (let dx = -R; dx <= R; dx++) {
                    const r = Math.hypot(dx, dy, dz) / R;
                    if (r >= 1) continue;
                    const Br = B * r;
                    const v = b[Math.min(Math.floor(Br), B - 1)] * core(Math.min(Br % 1, 1));
                    k[((dx + n) % n) + n * (((dy + n) % n) + n * ((dz + n) % n))] = v;
                    sum += v;
                }
            }
        }
        if (sum > 0) for (let i = 0; i < k.length; i++) k[i] /= sum;
        this._kernel = this._conv.kernelSpectrum(k);
    }

    clear() {
        this.A.fill(0);
        this._live.fill(0);
        this.generation = 0;
    }

    /**
     * Escribe un patrón sobre lo que haya, con centro en `center` y wrap (sus celdas
     * vacías no borran).
     * @param {{w: number, h: number, d: number, data: Float64Array}} cells
     * @param {number[]} [center] — por defecto, el del cubo
     */
    place({w, h, d, data}, center = [this.n >> 1, this.n >> 1, this.n >> 1]) {
        const {n, A, _live: live} = this;
        const at = (v, size, axis) => (((center[axis] - (size >> 1) + v) % n) + n) % n;
        for (let z = 0; z < d; z++) {
            for (let y = 0; y < h; y++) {
                const row = at(y, h, 1) + n * at(z, d, 2);
                live[row] = 1;
                for (let x = 0; x < w; x++) {
                    const v = data[x + w * (y + h * z)];
                    if (v) A[at(x, w, 0) + n * row] = v;
                }
            }
        }
    }

    /** Sopa: valores uniformes en 0..max dentro de una esfera central; vacío afuera. */
    randomize(max, radius, rng = Math.random) {
        const {n, A} = this, c = n / 2;
        for (let z = 0, i = 0; z < n; z++) {
            for (let y = 0; y < n; y++) {
                for (let x = 0; x < n; x++, i++) {
                    A[i] = Math.hypot(x - c, y - c, z - c) < radius ? max * rng() : 0;
                }
            }
        }
        this._live.fill(1);
        this.generation = 0;
    }

    step() {
        const {n, A, _U: U, _live: live} = this, {T, m, s, gn} = this.params;
        const need = this._emptyDecays() ? this._reachRows() : null;
        this._conv.convolve(A, this._kernel, U, need && live, need);
        const dt = 1 / T, k9 = 1 / (9 * s * s), k2 = 1 / (2 * s * s);
        for (let r = 0; r < live.length; r++) {
            if (need !== null && need[r] === 0) continue;
            let any = 0;
            for (let i = r * n, end = i + n; i < end; i++) {
                const d = U[i] - m;
                let g;
                if (gn === 1) {
                    const q = 1 - d * d * k9;
                    g = q > 0 ? q * q * q * q * 2 - 1 : -1;
                } else if (gn === 2) {
                    g = Math.exp(-d * d * k2) * 2 - 1;
                } else {
                    g = Math.abs(d) <= s ? 1 : -1;
                }
                const v = A[i] + dt * g;
                if (v > 0) {
                    A[i] = v > 1 ? 1 : v;
                    any = 1;
                } else {
                    A[i] = 0;
                }
            }
            live[r] = any;
        }
        this.generation++;
    }

    /**
     * El crecimiento con potencial 0 es negativo: el vacío lejos de la masa no cambia. El
     * margen cubre el redondeo de la FFT, que da potenciales de ~1e-17 en lugar de 0.
     */
    _emptyDecays() {
        const {m, s, gn} = this.params;
        if (gn === 1) return m >= 3 * s || 2 * (1 - m * m / (9 * s * s)) ** 4 - 1 < -1e-6;
        if (gn === 2) return 2 * Math.exp(-m * m / (2 * s * s)) - 1 < -1e-6;
        return m - s > 1e-6;
    }

    /**
     * Filas a las que llega el núcleo desde alguna con masa: a menos de R en y y en z (una
     * caja, algo mayor que el círculo exacto), con wrap.
     */
    _reachRows() {
        const {n, _live: live, _reachY: reachY, _reach: reach} = this;
        const mask = n - 1, D = Math.min(this.params.R - 1, n >> 1);
        // Ventana deslizante de 2D + 1 filas a lo largo de un eje de paso `stride`
        const dilate = (from, to, stride, lane) => {
            for (let l = 0; l < n; l++) {
                const o = l * lane;
                let count = 0;
                for (let k = -D; k <= D; k++) count += from[o + (k & mask) * stride];
                for (let i = 0; i < n; i++) {
                    to[o + i * stride] = count > 0 ? 1 : 0;
                    count += from[o + ((i + D + 1) & mask) * stride] - from[o + ((i - D) & mask) * stride];
                }
            }
        };
        dilate(live, reachY, 1, n);
        dilate(reachY, reach, n, 1);
        return reach;
    }

    /**
     * Estado para el renderer: valores a 0..255 en `out` y máximo por bloque de BLOCK³
     * en `occ`.
     * @param {Uint8Array} out — n³
     * @param {Uint8Array} occ — (n / BLOCK)³
     * @returns {{mass: number, center: number[]}} masa Σ A y centro de masa toroidal
     *   (media circular por eje)
     */
    snapshot(out, occ) {
        const {n, A, _live: live} = this;
        const px = new Float64Array(n), py = new Float64Array(n), pz = new Float64Array(n);
        for (let z = 0; z < n; z++) {
            for (let y = 0; y < n; y++) {
                const r = y + n * z;
                let i = r * n, row = 0;
                if (live[r] === 0) {
                    out.fill(0, i, i + n);
                    continue;
                }
                for (let x = 0; x < n; x++, i++) {
                    const v = A[i];
                    out[i] = (v * 255 + 0.5) | 0;
                    px[x] += v;
                    row += v;
                }
                py[y] += row;
                pz[z] += row;
            }
        }
        this._blockMax(out, occ);
        let mass = 0;
        for (const v of px) mass += v;
        const center = (p) => {
            let c = 0, s = 0;
            for (let i = 0; i < n; i++) {
                c += p[i] * Math.cos(2 * Math.PI * i / n);
                s += p[i] * Math.sin(2 * Math.PI * i / n);
            }
            return ((Math.atan2(s, c) / (2 * Math.PI) * n) + n) % n;
        };
        return {mass, center: mass > 0 ? [center(px), center(py), center(pz)] : [n / 2, n / 2, n / 2]};
    }

    /**
     * Máximo por bloque contando una celda más por lado (la interpolación lineal de la
     * textura la alcanza), un eje por vez: x, después y, después z.
     */
    _blockMax(src, occ) {
        const {n} = this, m = n / BLOCK, wrap = n - 1;
        this._bx ??= new Uint8Array(m * n * n);
        this._by ??= new Uint8Array(m * m * n);
        // De n a m valores a lo largo de un eje de paso `stride`
        const reduce = (from, to, stride, groups, live = null) => {
            for (let g = 0; g < groups; g++) {
                const fg = g * stride * n, tg = g * stride * m;
                if (live !== null && live[g] === 0) {
                    to.fill(0, tg, tg + stride * m);
                    continue;
                }
                for (let b = 0; b < m; b++) {
                    for (let l = 0; l < stride; l++) {
                        let max = 0;
                        for (let k = -1; k <= BLOCK; k++) {
                            const v = from[fg + ((b * BLOCK + k) & wrap) * stride + l];
                            if (v > max) max = v;
                        }
                        to[tg + b * stride + l] = max;
                    }
                }
            }
        };
        reduce(src, this._bx, 1, n * n, this._live);
        reduce(this._bx, this._by, m, n);
        reduce(this._by, occ, m * m, 1);
    }
}

export {Lenia3DSimulation};
