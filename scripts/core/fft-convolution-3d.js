/**
 * fft-convolution-3d.js — Convolución toroidal 3D por FFT real, sobre la 2D
 * (fft-convolution.js).
 *
 * El campo es i = x + n·(y + n·z). Para RealConv2D son n² filas contiguas de n: el
 * eje x (filas reales de a pares, separación hermítica) queda igual. Lo que cambia
 * es la etapa "entre filas": en lugar de una FFT de n² puntos, una de n sobre y
 * (dentro de cada plano z) y otra de n sobre z (entre planos enteros).
 *
 * Con las filas marcadas de convolve(), la FFT sobre y saltea también los planos vacíos
 * a la ida y los que no hacen falta a la vuelta. La de z siempre va entera.
 */
import {RealConv2D} from './fft-convolution.js';

class RealConv3D extends RealConv2D {
    /** @param {number} n — lado del cubo (potencia de 2) */
    constructor(n) {
        super(n, n * n);
        this._axis = this._row;   // cubo: los tres ejes usan las mismas tablas
    }

    _columnsForward(live) {
        const {n, w} = this, plane = n * w;
        for (let z = 0; z < n; z++) if (this._planeHas(live, z)) this._blocksForward(z * plane, w);
        this._blocksForward(0, plane);
    }

    _columnsInverse(need) {
        const {n, w} = this, plane = n * w;
        this._blocksInverse(0, plane);
        for (let z = 0; z < n; z++) if (this._planeHas(need, z)) this._blocksInverse(z * plane, w);
    }

    /** El plano z tiene alguna fila marcada (o no hay marcas). */
    _planeHas(rows, z) {
        if (rows === null) return true;
        const from = z * this.n;
        for (let r = from; r < from + this.n; r++) if (rows[r] !== 0) return true;
        return false;
    }

    /** FFT directa de n puntos entre n bloques contiguos de `len`, desde `org` (decimación en frecuencia). */
    _blocksForward(org, len) {
        const {Sr, Si} = this;
        const {size: n, cos, sin} = this._axis;
        let N = n;
        for (; N >= 4; N >>= 2) {
            const q = N >> 2, step = n / N, ql = q * len;
            for (let base = 0; base < n; base += N) {
                for (let j = 0, t = 0; j < q; j++, t += step) {
                    const c1 = cos[t], s1 = sin[t], c2 = cos[2 * t], s2 = sin[2 * t], c3 = cos[3 * t], s3 = sin[3 * t];
                    const from = org + (base + j) * len, to = from + len;
                    for (let a = from; a < to; a++) {
                        const b = a + ql, c = b + ql, d = c + ql;
                        const ar = Sr[a], ai = Si[a], br = Sr[b], bi = Si[b];
                        const cr = Sr[c], ci = Si[c], dr = Sr[d], di = Si[d];
                        const pr = ar + cr, pi = ai + ci, qr = br + dr, qi = bi + di;
                        const rr = ar - cr, ri = ai - ci, tr = br - dr, ti = bi - di;
                        Sr[a] = pr + qr;
                        Si[a] = pi + qi;
                        const xr = pr - qr, xi = pi - qi;
                        Sr[b] = xr * c2 + xi * s2;
                        Si[b] = xi * c2 - xr * s2;
                        const yr = rr + ti, yi = ri - tr;
                        Sr[c] = yr * c1 + yi * s1;
                        Si[c] = yi * c1 - yr * s1;
                        const vr = rr - ti, vi = ri + tr;
                        Sr[d] = vr * c3 + vi * s3;
                        Si[d] = vi * c3 - vr * s3;
                    }
                }
            }
        }
        if (N === 2) this._blockPairs(org, len, n);
    }

    /** Inversa sin escalar (decimación en tiempo). */
    _blocksInverse(org, len) {
        const {Sr, Si} = this;
        const {size: n, cos, sin, oddBits} = this._axis;
        if (oddBits) this._blockPairs(org, len, n);
        for (let N = oddBits ? 8 : 4; N <= n; N <<= 2) {
            const q = N >> 2, step = n / N, ql = q * len;
            for (let base = 0; base < n; base += N) {
                for (let j = 0, t = 0; j < q; j++, t += step) {
                    const c1 = cos[t], s1 = sin[t], c2 = cos[2 * t], s2 = sin[2 * t], c3 = cos[3 * t], s3 = sin[3 * t];
                    const from = org + (base + j) * len, to = from + len;
                    for (let a = from; a < to; a++) {
                        const b = a + ql, c = b + ql, d = c + ql;
                        const ar = Sr[a], ai = Si[a];
                        const br = Sr[b] * c2 - Si[b] * s2, bi = Sr[b] * s2 + Si[b] * c2;
                        const cr = Sr[c] * c1 - Si[c] * s1, ci = Sr[c] * s1 + Si[c] * c1;
                        const dr = Sr[d] * c3 - Si[d] * s3, di = Sr[d] * s3 + Si[d] * c3;
                        const pr = ar + br, pi = ai + bi, qr = ar - br, qi = ai - bi;
                        const rr = cr + dr, ri = ci + di, tr = di - ci, ti = cr - dr;
                        Sr[a] = pr + rr;
                        Si[a] = pi + ri;
                        Sr[b] = qr + tr;
                        Si[b] = qi + ti;
                        Sr[c] = pr - rr;
                        Si[c] = pi - ri;
                        Sr[d] = qr - tr;
                        Si[d] = qi - ti;
                    }
                }
            }
        }
    }

    _blockPairs(org, len, n) {
        const {Sr, Si} = this;
        for (let r = 0; r < n; r += 2) {
            const from = org + r * len, to = from + len;
            for (let a = from; a < to; a++) {
                const b = a + len;
                const ar = Sr[a], ai = Si[a], br = Sr[b], bi = Si[b];
                Sr[a] = ar + br;
                Si[a] = ai + bi;
                Sr[b] = ar - br;
                Si[b] = ai - bi;
            }
        }
    }
}

export {RealConv3D};
