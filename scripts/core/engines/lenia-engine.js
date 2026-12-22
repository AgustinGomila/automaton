/**
 * LeniaEngine — Lenia 2D (Bert Chan, 2019): autómata continuo en estado y espacio.
 *
 *   U = K ∗ A                     potencial: convolución con el núcleo normalizado (Σ K = 1)
 *   A ← clip(A + dt·G(U), 0, 1)   dt = 1/T
 *
 * Núcleo (LeniaND.py, kernel_shell): r = distancia / R, solo r < 1; con B anillos,
 * K(r) = b[min(⌊B·r⌋, B−1)] · core(B·r mod 1). Índices de config/lenia-rules.js.
 *
 * ─── Mundo ─────────────────────────────────────────────────────────────
 * Rectángulo width × height, con los bordes del selector de la app en cada eje
 * (wrapX: izquierda-derecha, wrapY: arriba-abajo):
 *   - Eje con wrap: el lado es potencia de 2 y la FFT, toroidal por naturaleza,
 *     lo cubre tal cual.
 *   - Eje sin wrap: la FFT se hace sobre el lado + R redondeado a potencia de 2,
 *     con el mundo en el comienzo y ceros en el resto. La franja de ceros (≥ R)
 *     separa un borde del otro: lo que hay del otro lado del borde cuenta como
 *     vacío (celdas muertas, como el modo Plano del 2D) y el lado puede ser
 *     cualquiera. El controlador elige lado = potencia de 2 − R para que la FFT
 *     cueste lo mismo que la toroidal.
 * Estado en Float64Array: las especies son sensibles a la precisión (las de
 * Chakazul se calcularon en float64). Layout column-major como el resto de la
 * app: i = x·height + y (el de la FFT es igual, con su propio alto).
 *
 * ─── Render ────────────────────────────────────────────────────────────
 * Dibuja sobre el grid rectangular con GridRenderer (el grid de la app se
 * redimensiona a width × height al activar). El estado se cuantiza a 0..255 en columnas
 * Uint8Array solo cuando el renderer las pide (una vez por frame, no por paso)
 * y se colorea con la paleta de 256 tonos de Lenia (config/mode-palettes.js)
 * por el path de paleta del renderer (también WASM). grid[][] no se usa.
 *
 * ─── Costo ─────────────────────────────────────────────────────────────
 * Convolución por FFT real (core/fft-convolution.js): no depende de R. En el
 * navegador: 0,6 ms/paso a 256 × 128, 2,5 ms a 512 × 256, 11 ms a 1024 × 512
 * con el mundo lleno; con una criatura sola, cerca de la mitad.
 *
 * Salteo del vacío: `_live` marca las columnas que pueden tener masa. Si en el vacío
 * el crecimiento es negativo, una columna sin masa a menos de R sigue en 0: el paso
 * solo transforma las que tienen masa y calcula las que están a su alcance, con el
 * mismo resultado. Una edición marca todas y el paso siguiente las ajusta.
 */

import {RealConv2D} from '../fft-convolution.js';
import {leniaColors} from '../../config/mode-palettes.js';
import {KERNEL_CORES} from '../../config/lenia-rules.js';

/** Menor potencia de 2 ≥ v (al menos 4, el mínimo de la FFT). */
function pow2Ceil(v) {
    let p = 4;
    while (p < v) p *= 2;
    return p;
}

class LeniaEngine {
    /**
     * @param {Object} ctx — contexto de SpecialEngineManager (usa ctx.renderer)
     */
    constructor(ctx) {
        this._ctx = ctx;
        this.isActive = false;
        this.width = 0;
        this.height = 0;
        this.wrapX = true;
        this.wrapY = true;
        this.A = null;
        this.params = null;
        this.generation = 0;
        this.mass = 0;
        this.kernelTaps = 0;
        this.colors = leniaColors();
    }

    /**
     * @param {Object} options
     * @param {number} options.width  — columnas del mundo (potencia de 2 si wrapX)
     * @param {number} options.height — filas del mundo (potencia de 2 si wrapY)
     * @param {Object} options.params — de normalizeParams/parseLeniaRule
     * @param {boolean} [options.wrapX=true] — borde izquierdo unido al derecho
     * @param {boolean} [options.wrapY=true] — borde superior unido al inferior
     */
    activate({width, height, params, wrapX = true, wrapY = true}) {
        this.params = params;
        this.wrapX = wrapX;
        this.wrapY = wrapY;
        this._allocate(width, height);
        this._buildKernel();
        this.generation = 0;
        this._ctx.renderer.setColorProvider(
            (idx) => this.colors[this._quantized()[idx]],
            {columns: () => this._columnsForRender(), palette: () => this.colors}
        );
        this._ctx.renderer.markAllDirty();
        this.isActive = true;
        return this;
    }

    deactivate() {
        this.isActive = false;
        this._ctx.renderer?.setColorProvider?.(null);
    }

    /**
     * Cambia el tamaño o los bordes del mundo. Con keep el contenido se conserva
     * centrado (recortado si el mundo se achica), sin reiniciar la cuenta: es el
     * cambio de bordes con el mundo en marcha; sin keep, el mundo queda vacío.
     * `params` cambia también la regla (así el núcleo se arma una sola vez).
     */
    resize(width, height, {wrapX = this.wrapX, wrapY = this.wrapY, keep = false, params = this.params} = {}) {
        const old = keep && this.A ? {A: this.A, W: this.width, H: this.height} : null;
        this.params = params;
        this.wrapX = wrapX;
        this.wrapY = wrapY;
        this._allocate(width, height);
        this._buildKernel();
        if (!old) {
            this.generation = 0;
            return;
        }
        const ox = (width - old.W) >> 1, oy = (height - old.H) >> 1;
        for (let x = 0; x < old.W; x++) {
            const nx = x + ox;
            if (nx < 0 || nx >= width) continue;
            for (let y = 0; y < old.H; y++) {
                const ny = y + oy;
                if (ny >= 0 && ny < height) this.A[nx * height + ny] = old.A[x * old.H + y];
            }
        }
        this._edited();
    }

    /** El núcleo (2R+1) entra en los ejes con wrap (en los otros la FFT se agranda sola). */
    fits(R) {
        const side = 2 * R + 1;
        return (!this.wrapX || side <= this.width) && (!this.wrapY || side <= this.height);
    }

    /** Cambia la regla sin tocar el estado; el núcleo se rearma solo si es otro. */
    setParams(params) {
        const {R, kn, bText} = this.params;
        this.params = params;
        if (params.R !== R || params.kn !== kn || params.bText !== bText) this._buildKernel();
    }

    /** Relee la paleta elegida (selector del panel). */
    applyPalette() {
        this.colors = leniaColors();
        this._ctx.renderer?.markAllDirty();
    }

    // ─── Estado ───────────────────────────────────────────────────────────

    clear() {
        this.A.fill(0);
        this.generation = 0;
        this._edited();
    }

    reset() {
        this.clear();
    }

    /**
     * Copia un patrón (row-major w × h, como lo decodifica decodeLeniaCells)
     * centrado en (cx, cy): en los ejes con wrap da la vuelta, en los otros se
     * recorta en el borde. Las celdas vacías del patrón no pisan el mundo
     * (clearFirst: false suma la criatura a lo que haya).
     */
    place({w, h, data}, {cx = this.width >> 1, cy = this.height >> 1, clearFirst = true} = {}) {
        const W = this.width, H = this.height, A = this.A;
        if (clearFirst) A.fill(0);
        const x0 = cx - (w >> 1), y0 = cy - (h >> 1);
        for (let y = 0; y < h; y++) {
            const wy = this._wrapIndex(y0 + y, H, this.wrapY);
            if (wy < 0) continue;
            for (let x = 0; x < w; x++) {
                const v = data[y * w + x];
                if (!v) continue;
                const wx = this._wrapIndex(x0 + x, W, this.wrapX);
                if (wx >= 0) A[wx * H + wy] = v;
            }
        }
        // Sumar una criatura a un mundo en marcha no reinicia la cuenta
        if (clearFirst) this.generation = 0;
        this._edited();
    }

    /**
     * Sopa aleatoria: valores uniformes en un rectángulo centrado de `frac`
     * del ancho y del alto; `density` es la fracción de celdas no vacías.
     */
    randomize(density = 0.5, frac = 0.5, rng = Math.random) {
        const W = this.width, H = this.height;
        const sw = Math.max(1, Math.floor(W * frac)), sh = Math.max(1, Math.floor(H * frac));
        const ox = (W - sw) >> 1, oy = (H - sh) >> 1;
        this.A.fill(0);
        for (let x = 0; x < sw; x++) {
            for (let y = 0; y < sh; y++) {
                if (rng() < density) this.A[(ox + x) * H + oy + y] = rng();
            }
        }
        this.generation = 0;
        this._edited();
    }

    /**
     * Desplaza el mundo (dx, dy) con wrap toroidal: el pan con Alt + arrastrar
     * (mueve la vista también con bordes cerrados, como en el 2D).
     */
    shift(dx, dy) {
        const W = this.width, H = this.height, A = this.A, tmp = this._U;
        const sx = ((dx % W) + W) % W, sy = ((dy % H) + H) % H;
        if (!sx && !sy) return;
        for (let x = 0; x < W; x++) {
            const src = x * H, dst = ((x + sx) % W) * H;
            for (let y = 0; y < H; y++) tmp[dst + (y + sy) % H] = A[src + y];
        }
        A.set(tmp.subarray(0, A.length));
        this._live.fill(1, 0, W);
        this._dirty = true;
        this._ctx.renderer?.markAllDirty();
    }

    /**
     * Pincel suave: suma una campana de radio `radius` en (cx, cy), o la borra.
     * @returns {boolean} si cambió algo
     */
    paint(cx, cy, radius, erase = false) {
        const W = this.width, H = this.height, A = this.A;
        let changed = false, delta = 0;
        for (let dx = -radius; dx <= radius; dx++) {
            const x = this._wrapIndex(cx + dx, W, this.wrapX);
            if (x < 0) continue;
            for (let dy = -radius; dy <= radius; dy++) {
                const d = Math.hypot(dx, dy) / radius;
                if (d > 1) continue;
                const y = this._wrapIndex(cy + dy, H, this.wrapY);
                if (y < 0) continue;
                const i = x * H + y;
                const v = erase ? 0 : Math.max(A[i], 1 - d * d);
                if (v !== A[i]) {
                    delta += v - A[i];
                    A[i] = v;
                    changed = true;
                }
            }
        }
        // Masa por diferencia: un trazo pinta decenas de puntos por evento, y sumar el
        // mundo entero en cada uno costaba más que pintarlo
        if (changed) this._edited(Math.max(0, this.mass + delta));
        return changed;
    }

    // ─── Paso ─────────────────────────────────────────────────────────────

    /** @returns {boolean} continued: false si el mundo quedó vacío y no puede revivir */
    step() {
        const A = this.A, U = this._U;
        const W = this.width, H = this.height, fh = this._fh;
        const live = this._live;
        const need = this._emptyDecays() ? this._reachColumns() : null;
        // Con un eje sin wrap la FFT es más grande: el mundo va al comienzo del
        // buffer, que tiene ceros en el resto (nunca se escriben)
        let src = A;
        if (this._P) {
            src = this._P;
            if (fh === H) src.set(A);
            else for (let x = 0; x < W; x++) src.set(A.subarray(x * H, x * H + H), x * fh);
        }
        this._conv.convolve(src, this._kernelSpectrum, U, need && live, need);
        // Columnas de U al layout del mundo (alto H): la copia va hacia adelante sin pisarse
        if (fh !== H) for (let x = 0; x < W; x++) U.copyWithin(x * H, x * fh, x * fh + H);

        const {T, m, s, gn} = this.params;
        const dt = 1 / T;
        const k9 = 1 / (9 * s * s), k2 = 1 / (2 * s * s);
        let mass = 0;
        for (let x = 0; x < W; x++) {
            if (need !== null && need[x] === 0) continue;
            const from = x * H, to = from + H;
            const before = mass;
            if (gn === 1) {
                for (let i = from; i < to; i++) {
                    const d = U[i] - m;
                    const q = 1 - d * d * k9;
                    const g = q > 0 ? q * q * q * q * 2 - 1 : -1;
                    let v = A[i] + dt * g;
                    v = v < 0 ? 0 : (v > 1 ? 1 : v);
                    A[i] = v;
                    mass += v;
                }
            } else if (gn === 2) {
                for (let i = from; i < to; i++) {
                    const d = U[i] - m;
                    let v = A[i] + dt * (Math.exp(-d * d * k2) * 2 - 1);
                    v = v < 0 ? 0 : (v > 1 ? 1 : v);
                    A[i] = v;
                    mass += v;
                }
            } else {
                for (let i = from; i < to; i++) {
                    let v = A[i] + dt * (Math.abs(U[i] - m) <= s ? 1 : -1);
                    v = v < 0 ? 0 : (v > 1 ? 1 : v);
                    A[i] = v;
                    mass += v;
                }
            }
            live[x] = this._columnLive(before, mass, from, to);
        }
        this.mass = mass;
        this.generation++;
        this._dirty = true;
        // Lenia cambia casi todo el mundo en cada paso: render completo
        this._ctx.renderer.markAllDirty();
        // Vacío: revive solo si el crecimiento con U = 0 es positivo (|m| chico)
        return mass > 0 || this._growthAtZero() > 0;
    }

    /** Lenia no lleva lista de cambios: el renderer repinta todo (markAllDirty). */
    getChangedCells() {
        return [];
    }

    /** Población = masa total Σ A, redondeada (la densidad es masa / celdas). */
    getPopulation() {
        return Math.round(this.mass);
    }

    getInfo() {
        return {
            width: this.width,
            height: this.height,
            wrapX: this.wrapX,
            wrapY: this.wrapY,
            params: this.params,
            mass: this.mass,
            kernelTaps: this.kernelTaps,
            time: this.params ? this.generation / this.params.T : 0,
        };
    }

    // ─── Privados ─────────────────────────────────────────────────────────

    _allocate(width, height) {
        for (const [v, wrap] of [[width, this.wrapX], [height, this.wrapY]]) {
            if (!Number.isInteger(v) || v < 1) throw new Error(`Lenia: lado ${v} inválido`);
            if (wrap && (v < 4 || (v & (v - 1)) !== 0)) throw new Error(`Lenia: ${v} no es potencia de 2`);
        }
        this.width = width;
        this.height = height;
        const cells = width * height;
        this.A = new Float64Array(cells);
        this._conv = null;   // la arma _buildKernel: su tamaño depende de R sin wrap
        this._q = new Uint8Array(cells);
        this._cols = Array.from({length: width}, (_, x) => this._q.subarray(x * height, (x + 1) * height));
        this.mass = 0;
        this._dirty = true;
    }

    /** Núcleo normalizado, centrado en el origen con wrap, y su espectro (real: núcleo par). */
    _buildKernel() {
        const W = this.width, H = this.height;
        const {R, b, kn} = this.params;
        if (!this.fits(R)) throw new Error(`Lenia: R=${R} no entra en ${W}×${H}`);
        // Tamaño de la FFT: el lado en los ejes con wrap; lado + R (la franja de
        // ceros que separa los bordes) a potencia de 2 en los otros
        const fw = this.wrapX ? W : pow2Ceil(W + R);
        const fh = this.wrapY ? H : pow2Ceil(H + R);
        if (!this._conv || this._fw !== fw || this._fh !== fh) {
            // Filas contiguas de la FFT = columnas del grid (alto), tantas como el ancho
            this._conv = new RealConv2D(fh, fw);
            this._fw = fw;
            this._fh = fh;
            this._U = new Float64Array(fw * fh);
            this._P = fw === W && fh === H ? null : new Float64Array(fw * fh);
            // Por columna de la FFT: 1 si puede tener masa. Las de la franja de ceros, 0
            this._live = new Uint8Array(fw).fill(1, 0, W);
            this._reach = new Uint8Array(fw);
        }
        const core = KERNEL_CORES[kn];
        const B = b.length;
        const k = new Float64Array(fw * fh);
        let sum = 0, taps = 0;
        for (let dx = -R; dx <= R; dx++) {
            for (let dy = -R; dy <= R; dy++) {
                const r = Math.hypot(dx, dy) / R;
                if (r >= 1) continue;
                taps++;
                const Br = B * r;
                const v = b[Math.min(Math.floor(Br), B - 1)] * core(Math.min(Br % 1, 1));
                if (!v) continue;
                k[((dx + fw) % fw) * fh + ((dy + fh) % fh)] = v;
                sum += v;
            }
        }
        if (sum > 0) for (let i = 0; i < k.length; i++) k[i] /= sum;
        this._kernelSpectrum = this._conv.kernelSpectrum(k);
        this.kernelTaps = taps;
    }

    /** Índice en un eje: con wrap da la vuelta; sin wrap, −1 fuera del mundo. */
    _wrapIndex(v, size, wrap) {
        if (wrap) return ((v % size) + size) % size;
        return v >= 0 && v < size ? v : -1;
    }

    /**
     * 1 si la columna A[from..to) quedó con masa. La suma acumulada lo dice casi siempre;
     * si no creció se mira celda a celda, porque un valor ínfimo puede perderse en ella.
     */
    _columnLive(before, after, from, to) {
        if (after > before) return 1;
        const A = this.A;
        for (let i = from; i < to; i++) if (A[i] !== 0) return 1;
        return 0;
    }

    /**
     * El vacío lejos de la masa no cambia: el crecimiento con U = 0 es negativo. El margen
     * cubre el redondeo de la FFT, que da potenciales de ~1e-17 en lugar de 0 (igual que
     * en Lenia3DSimulation).
     */
    _emptyDecays() {
        const {m, s, gn} = this.params;
        return gn === 1 || gn === 2 ? this._growthAtZero() < -1e-6 : Math.abs(m) - s > 1e-6;
    }

    /** Columnas de la FFT a menos de R de alguna con masa, con wrap (la franja de ceros separa los bordes). */
    _reachColumns() {
        const {_live: live, _reach: reach, _fw: fw} = this;
        const mask = fw - 1, D = Math.min(this.params.R - 1, fw >> 1);
        // Ventana deslizante de 2D + 1 columnas
        let count = 0;
        for (let k = -D; k <= D; k++) count += live[k & mask];
        for (let x = 0; x < fw; x++) {
            reach[x] = count > 0 ? 1 : 0;
            count += live[(x + D + 1) & mask] - live[(x - D) & mask];
        }
        return reach;
    }

    _growthAtZero() {
        const {m, s, gn} = this.params;
        if (gn === 1) {
            const q = 1 - (m * m) / (9 * s * s);
            return q > 0 ? q ** 4 * 2 - 1 : -1;
        }
        if (gn === 2) return Math.exp(-(m * m) / (2 * s * s)) * 2 - 1;
        return Math.abs(m) <= s ? 1 : -1;
    }

    /** Tras editar A fuera del paso: masa y render al día. */
    _edited(mass = this._totalMass()) {
        this.mass = mass;
        this._live.fill(1, 0, this.width);
        this._dirty = true;
        this._ctx.renderer?.markAllDirty();
    }

    _totalMass() {
        let mass = 0;
        for (let i = 0; i < this.A.length; i++) mass += this.A[i];
        return mass;
    }

    /** Estado cuantizado a 0..255 (al día con A). */
    _quantized() {
        if (this._dirty) {
            const A = this.A, q = this._q, H = this.height;
            for (let x = 0; x < this.width; x++) {
                const from = x * H, to = from + H;
                if (this._live[x] === 0) q.fill(0, from, to);
                else for (let i = from; i < to; i++) q[i] = (A[i] * 255 + 0.5) | 0;
            }
            this._dirty = false;
        }
        return this._q;
    }

    _columnsForRender() {
        this._quantized();
        return this._cols;
    }
}

export {LeniaEngine};
