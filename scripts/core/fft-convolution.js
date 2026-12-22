/**
 * fft-convolution.js — Convolución 2D toroidal de un campo real n × rows por FFT
 * real (Lenia: potencial U = K ∗ A con núcleos de hasta ~4000 vecinos, cuyo
 * costo por FFT no depende del radio).
 *
 * El layout es plano con "filas" contiguas de n (n y rows potencias de 2, no
 * necesariamente iguales): sirve igual para row-major o column-major (i = x·h + y,
 * el de la app), porque la convolución con un núcleo radial es simétrica en los
 * dos ejes.
 *
 * Frente a una FFT 2D compleja con columnas copiadas una por una (medido en el
 * prototipo: 2,3× a 128², 3,2× a 512², con paridad hasta el redondeo):
 *   - Filas: dos filas reales por FFT compleja (z = a + i·b) y separación por
 *     simetría: Xa[k] = (Z[k] + Z̄[n−k]) / 2, Xb[k] = (Z[k] − Z̄[n−k]) / 2i.
 *     Solo se guardan k = 0..n/2 (el resto es el conjugado): espectro rows × (n/2+1).
 *   - Columnas: la FFT entre filas (rows puntos) se aplica a filas enteras a la vez
 *     (mariposas entre filas, bucle interno contiguo), sin copiar columnas.
 *   - Inversa: columnas igual; filas de a pares, reconstruyendo el espectro
 *     completo por simetría hermítica: IFFT(Xa + i·Xb) = a + i·b.
 * Mitad de FFTs de fila y n/2+1 columnas en lugar de n.
 */

export class RealConv2D {
    /**
     * Campo de `rows` filas contiguas de `n` valores (n·rows en total). En el layout
     * column-major de la app (i = x·h + y) una "fila" es una columna: n = alto, rows = ancho.
     * @param {number} n    — largo de fila, potencia de 2 (≥ 4)
     * @param {number} rows — cantidad de filas, potencia de 2 (≥ 4); por defecto n (cuadrado)
     */
    constructor(n, rows = n) {
        for (const v of [n, rows]) {
            if (v < 4 || (v & (v - 1)) !== 0) throw new Error(`RealConv2D: ${v} no es potencia de 2`);
        }
        this.n = n;
        this.rows = rows;
        this.h = n >> 1;
        this.w = this.h + 1;
        // FFT a lo largo de la fila (n puntos) y entre filas (rows puntos)
        this._row = RealConv2D._tables(n);
        this._col = rows === n ? this._row : RealConv2D._tables(rows);
        this.zr = new Float64Array(n);
        this.zi = new Float64Array(n);
        this.Sr = new Float64Array(rows * this.w);
        this.Si = new Float64Array(rows * this.w);
    }

    /** Bit-reversal y twiddles de una FFT de `size` puntos. */
    static _tables(size) {
        const bits = Math.log2(size);
        const rev = new Uint32Array(size);
        for (let i = 0; i < size; i++) {
            let r = 0;
            for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
            rev[i] = r;
        }
        const half = size >> 1;
        const cos = new Float64Array(half), sin = new Float64Array(half);
        for (let k = 0; k < half; k++) {
            cos[k] = Math.cos(2 * Math.PI * k / size);
            sin[k] = Math.sin(2 * Math.PI * k / size);
        }
        return {size, rev, cos, sin};
    }

    /**
     * Espectro de un núcleo real y par: se guarda solo la parte real (la
     * imaginaria es redondeo), en el layout rows × (n/2+1) de este módulo.
     * @param {Float64Array} k — rows × n, centrado en el origen con wrap
     */
    kernelSpectrum(k) {
        this.forward(k);
        return Float64Array.from(this.Sr);
    }

    /** out = K ∗ A (toroidal), con K dado por kernelSpectrum. */
    convolve(A, Kr, out) {
        this.forward(A);
        const Sr = this.Sr, Si = this.Si;
        for (let i = 0; i < Sr.length; i++) {
            const k = Kr[i];
            Sr[i] *= k;
            Si[i] *= k;
        }
        this.inverse(out);
    }

    forward(A) {
        const {n, rows, h, w, zr, zi, Sr, Si} = this;
        const mask = n - 1;
        for (let y = 0; y < rows; y += 2) {
            const oa = y * n, ob = oa + n;
            for (let x = 0; x < n; x++) {
                zr[x] = A[oa + x];
                zi[x] = A[ob + x];
            }
            this._fft(zr, zi, false);
            const sa = y * w, sb = sa + w;
            for (let k = 0; k <= h; k++) {
                const j = (n - k) & mask;
                const Zr = zr[k], Zi = zi[k], Cr = zr[j], Ci = -zi[j];
                Sr[sa + k] = (Zr + Cr) * 0.5;
                Si[sa + k] = (Zi + Ci) * 0.5;
                // Xb = −i·(Z − Z̄[n−k]) / 2
                Sr[sb + k] = (Zi - Ci) * 0.5;
                Si[sb + k] = -(Zr - Cr) * 0.5;
            }
        }
        this._columns(false);
    }

    inverse(out) {
        const {n, rows, h, w, zr, zi, Sr, Si} = this;
        this._columns(true);
        const scale = 1 / (n * rows);
        for (let y = 0; y < rows; y += 2) {
            const sa = y * w, sb = sa + w;
            for (let k = 0; k < n; k++) {
                let aR, aI, bR, bI;
                if (k <= h) {
                    aR = Sr[sa + k]; aI = Si[sa + k];
                    bR = Sr[sb + k]; bI = Si[sb + k];
                } else {
                    const j = n - k;
                    aR = Sr[sa + j]; aI = -Si[sa + j];
                    bR = Sr[sb + j]; bI = -Si[sb + j];
                }
                // Z = a + i·b
                zr[k] = aR - bI;
                zi[k] = aI + bR;
            }
            this._fft(zr, zi, true);
            const oa = y * n, ob = oa + n;
            for (let x = 0; x < n; x++) {
                out[oa + x] = zr[x] * scale;
                out[ob + x] = zi[x] * scale;
            }
        }
    }

    /** FFT entre filas sobre las w columnas del espectro a la vez (mariposas entre filas). */
    _columns(inv) {
        const {w, Sr, Si} = this;
        const {size: n, rev, cos, sin} = this._col;
        for (let i = 0; i < n; i++) {
            const j = rev[i];
            if (j <= i) continue;
            const a = i * w, b = j * w;
            for (let c = 0; c < w; c++) {
                let t = Sr[a + c]; Sr[a + c] = Sr[b + c]; Sr[b + c] = t;
                t = Si[a + c]; Si[a + c] = Si[b + c]; Si[b + c] = t;
            }
        }
        const sgn = inv ? 1 : -1;
        for (let size = 2; size <= n; size <<= 1) {
            const half = size >> 1, step = n / size;
            for (let i = 0; i < n; i += size) {
                for (let j = 0, k = 0; j < half; j++, k += step) {
                    const wr = cos[k], wi = sgn * sin[k];
                    const a = (i + j) * w, b = (i + j + half) * w;
                    for (let c = 0; c < w; c++) {
                        const br = Sr[b + c], bi = Si[b + c];
                        const tr = wr * br - wi * bi;
                        const ti = wr * bi + wi * br;
                        const ar = Sr[a + c], ai = Si[a + c];
                        Sr[b + c] = ar - tr;
                        Si[b + c] = ai - ti;
                        Sr[a + c] = ar + tr;
                        Si[a + c] = ai + ti;
                    }
                }
            }
        }
    }

    /** FFT 1D compleja in-place de n puntos (sin escalar). */
    _fft(re, im, inv) {
        const {size: n, rev, cos, sin} = this._row;
        for (let i = 0; i < n; i++) {
            const j = rev[i];
            if (j > i) {
                let t = re[i]; re[i] = re[j]; re[j] = t;
                t = im[i]; im[i] = im[j]; im[j] = t;
            }
        }
        const sgn = inv ? 1 : -1;
        for (let size = 2; size <= n; size <<= 1) {
            const half = size >> 1, step = n / size;
            for (let i = 0; i < n; i += size) {
                for (let j = 0, k = 0; j < half; j++, k += step) {
                    const wr = cos[k], wi = sgn * sin[k];
                    const a = i + j, b = a + half;
                    const br = re[b], bi = im[b];
                    const tr = wr * br - wi * bi;
                    const ti = wr * bi + wi * br;
                    re[b] = re[a] - tr;
                    im[b] = im[a] - ti;
                    re[a] += tr;
                    im[a] += ti;
                }
            }
        }
    }
}
