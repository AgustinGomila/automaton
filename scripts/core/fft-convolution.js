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
 * Estructura (medida contra las versiones anteriores en docs/performance-optimizations.md):
 *   - Filas: dos filas reales por FFT compleja (z = a + i·b) y separación por
 *     simetría: Xa[k] = (Z[k] + Z̄[n−k]) / 2, Xb[k] = (Z[k] − Z̄[n−k]) / 2i.
 *     Solo se guardan k = 0..n/2 (el resto es el conjugado): espectro rows × (n/2+1).
 *   - Columnas: la FFT entre filas (rows puntos) se aplica a filas enteras a la vez
 *     (mariposas entre filas, bucle interno contiguo), sin copiar columnas.
 *   - Inversa: columnas igual; filas de a pares, reconstruyendo el espectro
 *     completo por simetría hermítica: IFFT(Xa + i·Xb) = a + i·b.
 *   - Radix-4 (con una etapa radix-2 si el tamaño no es potencia de 4) y sin
 *     reordenar: la directa (decimación en frecuencia) deja la salida en orden de
 *     bits invertidos y la inversa (decimación en tiempo) la toma así. Entre
 *     filas ese orden no importa, porque el núcleo queda en el mismo; a lo largo
 *     de la fila se resuelve con índices al separar y juntar los pares.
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

    /** Bit-reversal y twiddles de una FFT de `size` puntos (radix-4 usa hasta 3/4 de vuelta). */
    static _tables(size) {
        const bits = Math.log2(size);
        const rev = new Uint32Array(size);
        const cos = new Float64Array(size), sin = new Float64Array(size);
        for (let i = 0; i < size; i++) {
            rev[i] = (rev[i >> 1] >> 1) | ((i & 1) << (bits - 1));
            cos[i] = Math.cos(2 * Math.PI * i / size);
            sin[i] = Math.sin(2 * Math.PI * i / size);
        }
        return {size, rev, cos, sin, oddBits: (bits & 1) === 1};
    }

    /**
     * Espectro de un núcleo real y par: se guarda solo la parte real (la imaginaria
     * es redondeo), ya con la escala 1/(n·rows) de la inversa y en el orden interno
     * de este módulo (filas en bits invertidos): solo sirve para convolve().
     * @param {Float64Array} k — rows × n, centrado en el origen con wrap
     */
    kernelSpectrum(k) {
        this._forward(k);
        const scale = 1 / (this.n * this.rows);
        const Kr = new Float64Array(this.Sr.length);
        for (let i = 0; i < Kr.length; i++) Kr[i] = this.Sr[i] * scale;
        return Kr;
    }

    /**
     * out = K ∗ A (toroidal), con K dado por kernelSpectrum.
     * @param {Uint8Array|null} [live] — por fila de A, 0 si es toda ceros: no se transforma
     * @param {Uint8Array|null} [need] — por fila de out, 0 si no hace falta: queda sin escribir
     */
    convolve(A, Kr, out, live = null, need = null) {
        this._forward(A, live);
        const Sr = this.Sr, Si = this.Si;
        for (let i = 0; i < Sr.length; i++) {
            const k = Kr[i];
            Sr[i] *= k;
            Si[i] *= k;
        }
        this._inverse(out, need);
    }

    _forward(A, live = null) {
        const {n, rows, h, w, zr, zi, Sr, Si} = this;
        const rev = this._row.rev;
        const mask = n - 1;
        for (let y = 0; y < rows; y += 2) {
            const sa = y * w, sb = sa + w;
            if (live !== null && (live[y] | live[y + 1]) === 0) {
                Sr.fill(0, sa, sb + w);
                Si.fill(0, sa, sb + w);
                continue;
            }
            const oa = y * n, ob = oa + n;
            for (let x = 0; x < n; x++) {
                zr[x] = A[oa + x];
                zi[x] = A[ob + x];
            }
            this._rowForward(zr, zi);
            for (let k = 0; k <= h; k++) {
                const p = rev[k], j = rev[(n - k) & mask];
                const Zr = zr[p], Zi = zi[p], Cr = zr[j], Ci = -zi[j];
                Sr[sa + k] = (Zr + Cr) * 0.5;
                Si[sa + k] = (Zi + Ci) * 0.5;
                // Xb = −i·(Z − Z̄[n−k]) / 2
                Sr[sb + k] = (Zi - Ci) * 0.5;
                Si[sb + k] = (Cr - Zr) * 0.5;
            }
        }
        this._columnsForward(live);
    }

    _inverse(out, need) {
        const {n, rows, h, w, zr, zi, Sr, Si} = this;
        const rev = this._row.rev;
        this._columnsInverse(need);
        for (let y = 0; y < rows; y += 2) {
            if (need !== null && (need[y] | need[y + 1]) === 0) continue;
            const sa = y * w, sb = sa + w;
            for (let k = 0; k <= h; k++) {
                const aR = Sr[sa + k], aI = Si[sa + k];
                const bR = Sr[sb + k], bI = Si[sb + k];
                // Z = a + i·b; en n−k, con los conjugados de a y b
                const p = rev[k];
                zr[p] = aR - bI;
                zi[p] = aI + bR;
                if (k > 0 && k < h) {
                    const j = rev[n - k];
                    zr[j] = aR + bI;
                    zi[j] = bR - aI;
                }
            }
            this._rowInverse(zr, zi);
            const oa = y * n, ob = oa + n;
            for (let x = 0; x < n; x++) {
                out[oa + x] = zr[x];
                out[ob + x] = zi[x];
            }
        }
    }

    // ─── FFT de una fila (n puntos, contiguos) ────────────────────────────

    /** Directa, decimación en frecuencia: entrada en orden, salida en bits invertidos. */
    _rowForward(re, im) {
        const {size: n, cos, sin} = this._row;
        let N = n;
        for (; N >= 4; N >>= 2) {
            const q = N >> 2, step = n / N;
            for (let j = 0, t = 0; j < q; j++, t += step) {
                const c1 = cos[t], s1 = sin[t];
                const c2 = cos[2 * t], s2 = sin[2 * t];
                const c3 = cos[3 * t], s3 = sin[3 * t];
                for (let a = j; a < n; a += N) {
                    const b = a + q, c = b + q, d = c + q;
                    const ar = re[a], ai = im[a], br = re[b], bi = im[b];
                    const cr = re[c], ci = im[c], dr = re[d], di = im[d];
                    const pr = ar + cr, pi = ai + ci, qr = br + dr, qi = bi + di;
                    const rr = ar - cr, ri = ai - ci, tr = br - dr, ti = bi - di;
                    re[a] = pr + qr;
                    im[a] = pi + qi;
                    let xr = pr - qr, xi = pi - qi;
                    re[b] = xr * c2 + xi * s2;
                    im[b] = xi * c2 - xr * s2;
                    xr = rr + ti;
                    xi = ri - tr;
                    re[c] = xr * c1 + xi * s1;
                    im[c] = xi * c1 - xr * s1;
                    xr = rr - ti;
                    xi = ri + tr;
                    re[d] = xr * c3 + xi * s3;
                    im[d] = xi * c3 - xr * s3;
                }
            }
        }
        if (N === 2) this._rowPairs(re, im);
    }

    /** Inversa (sin escalar), decimación en tiempo: entrada en bits invertidos, salida en orden. */
    _rowInverse(re, im) {
        const {size: n, cos, sin, oddBits} = this._row;
        if (oddBits) this._rowPairs(re, im);
        for (let N = oddBits ? 8 : 4; N <= n; N <<= 2) {
            const q = N >> 2, step = n / N;
            for (let j = 0, t = 0; j < q; j++, t += step) {
                const c1 = cos[t], s1 = sin[t];
                const c2 = cos[2 * t], s2 = sin[2 * t];
                const c3 = cos[3 * t], s3 = sin[3 * t];
                for (let a = j; a < n; a += N) {
                    const b = a + q, c = b + q, d = c + q;
                    const ar = re[a], ai = im[a];
                    const br = re[b] * c2 - im[b] * s2, bi = re[b] * s2 + im[b] * c2;
                    const cr = re[c] * c1 - im[c] * s1, ci = re[c] * s1 + im[c] * c1;
                    const dr = re[d] * c3 - im[d] * s3, di = re[d] * s3 + im[d] * c3;
                    const pr = ar + br, pi = ai + bi, qr = ar - br, qi = ai - bi;
                    const rr = cr + dr, ri = ci + di, tr = di - ci, ti = cr - dr;
                    re[a] = pr + rr;
                    im[a] = pi + ri;
                    re[b] = qr + tr;
                    im[b] = qi + ti;
                    re[c] = pr - rr;
                    im[c] = pi - ri;
                    re[d] = qr - tr;
                    im[d] = qi - ti;
                }
            }
        }
    }

    /** Etapa radix-2 entre vecinos (sin twiddles). */
    _rowPairs(re, im) {
        for (let a = 0; a < re.length; a += 2) {
            const ar = re[a], ai = im[a], br = re[a + 1], bi = im[a + 1];
            re[a] = ar + br;
            im[a] = ai + bi;
            re[a + 1] = ar - br;
            im[a + 1] = ai - bi;
        }
    }

    // ─── FFT entre filas (rows puntos), sobre las w columnas del espectro ──

    /** Las mismas mariposas que _rowForward, cada una sobre cuatro filas enteras. */
    _columnsForward() {
        const {w, Sr, Si} = this;
        const {size: n, cos, sin} = this._col;
        let N = n;
        for (; N >= 4; N >>= 2) {
            const q = N >> 2, step = n / N, qw = q * w;
            for (let base = 0; base < n; base += N) {
                for (let j = 0, t = 0; j < q; j++, t += step) {
                    const c1 = cos[t], s1 = sin[t];
                    const c2 = cos[2 * t], s2 = sin[2 * t];
                    const c3 = cos[3 * t], s3 = sin[3 * t];
                    const from = (base + j) * w, to = from + w;
                    for (let a = from; a < to; a++) {
                        const b = a + qw, c = b + qw, d = c + qw;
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
        if (N === 2) this._columnPairs();
    }

    /** Las mismas mariposas que _rowInverse, cada una sobre cuatro filas enteras. */
    _columnsInverse() {
        const {w, Sr, Si} = this;
        const {size: n, cos, sin, oddBits} = this._col;
        if (oddBits) this._columnPairs();
        for (let N = oddBits ? 8 : 4; N <= n; N <<= 2) {
            const q = N >> 2, step = n / N, qw = q * w;
            for (let base = 0; base < n; base += N) {
                for (let j = 0, t = 0; j < q; j++, t += step) {
                    const c1 = cos[t], s1 = sin[t];
                    const c2 = cos[2 * t], s2 = sin[2 * t];
                    const c3 = cos[3 * t], s3 = sin[3 * t];
                    const from = (base + j) * w, to = from + w;
                    for (let a = from; a < to; a++) {
                        const b = a + qw, c = b + qw, d = c + qw;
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

    /** Etapa radix-2 entre filas vecinas (sin twiddles). */
    _columnPairs() {
        const {w, rows, Sr, Si} = this;
        for (let r = 0; r < rows; r += 2) {
            const from = r * w, to = from + w;
            for (let a = from; a < to; a++) {
                const b = a + w;
                const ar = Sr[a], ai = Si[a], br = Sr[b], bi = Si[b];
                Sr[a] = ar + br;
                Si[a] = ai + bi;
                Sr[b] = ar - br;
                Si[b] = ai - bi;
            }
        }
    }
}
