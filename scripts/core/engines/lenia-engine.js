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
 * Cuadrado n × n con n potencia de 2 (la FFT lo exige) y toroidal (la FFT lo
 * es). Estado en Float64Array: las especies son sensibles a la precisión
 * (las de Chakazul se calcularon en float64). Layout column-major como el
 * resto de la app: i = x·n + y.
 *
 * ─── Render ────────────────────────────────────────────────────────────
 * Dibuja sobre el grid rectangular con GridRenderer (el grid de la app se
 * redimensiona a n × n al activar). El estado se cuantiza a 0..255 en columnas
 * Uint8Array solo cuando el renderer las pide (una vez por frame, no por paso)
 * y se colorea con la paleta de 256 tonos de Lenia (config/mode-palettes.js)
 * por el path de paleta del renderer (también WASM). grid[][] no se usa.
 *
 * ─── Costo ─────────────────────────────────────────────────────────────
 * Convolución por FFT real (core/fft-convolution.js): no depende de R. En el
 * prototipo: 0,5 ms/paso a 128², 2,2 ms a 256², 12,5 ms a 512² (Chrome).
 */

import {RealConv2D} from '../fft-convolution.js';
import {leniaColors} from '../../config/mode-palettes.js';

const KERNEL_CORES = Object.freeze({
    1: r => Math.pow(4 * r * (1 - r), 4),
    2: r => (r > 0 && r < 1) ? Math.exp(4 - 1 / (r * (1 - r))) : 0,
    3: r => (r >= 0.25 && r <= 0.75) ? 1 : 0,
    4: r => (r >= 0.25 && r <= 0.75) ? 1 : (r < 0.25 ? 0.5 : 0),
});

class LeniaEngine {
    /**
     * @param {Object} ctx — contexto de SpecialEngineManager (usa ctx.renderer)
     */
    constructor(ctx) {
        this._ctx = ctx;
        this.isActive = false;
        this.n = 0;
        this.A = null;
        this.params = null;
        this.generation = 0;
        this.mass = 0;
        this.kernelTaps = 0;
        this.colors = leniaColors();
    }

    /**
     * @param {Object} options
     * @param {number} options.size — lado del mundo (potencia de 2)
     * @param {Object} options.params — de normalizeParams/parseLeniaRule
     */
    activate({size, params}) {
        this.params = params;
        this._allocate(size);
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

    /** Cambia el lado del mundo; el contenido se pierde (no hay equivalente). */
    resize(size) {
        this._allocate(size);
        this._buildKernel();
        this.generation = 0;
    }

    /** Cambia la regla sin tocar el estado. */
    setParams(params) {
        this.params = params;
        this._buildKernel();
        this._dirty = true;
    }

    /** Relee la paleta elegida (selector del panel). */
    applyPalette() {
        this.colors = leniaColors();
        this._ctx.renderer?.markAllDirty();
    }

    // ─── Estado ───────────────────────────────────────────────────────────

    clear() {
        this.A.fill(0);
        this.mass = 0;
        this.generation = 0;
        this._edited();
    }

    reset() {
        this.clear();
    }

    /**
     * Copia un patrón (row-major w × h, como lo decodifica decodeLeniaCells)
     * centrado en (cx, cy); con wrap toroidal.
     */
    place({w, h, data}, {cx = this.n >> 1, cy = this.n >> 1, clearFirst = true} = {}) {
        const n = this.n, A = this.A;
        if (clearFirst) A.fill(0);
        const x0 = cx - (w >> 1), y0 = cy - (h >> 1);
        for (let y = 0; y < h; y++) {
            const wy = ((y0 + y) % n + n) % n;
            for (let x = 0; x < w; x++) {
                const v = data[y * w + x];
                if (!v) continue;
                A[(((x0 + x) % n + n) % n) * n + wy] = v;
            }
        }
        this.generation = 0;
        this._edited();
    }

    /**
     * Sopa aleatoria: valores uniformes en un cuadrado centrado de lado
     * `frac`·n; `density` es la fracción de celdas no vacías.
     */
    randomize(density = 0.5, frac = 0.5, rng = Math.random) {
        const n = this.n, side = Math.max(1, Math.floor(n * frac)), o = (n - side) >> 1;
        this.A.fill(0);
        for (let x = 0; x < side; x++) {
            for (let y = 0; y < side; y++) {
                if (rng() < density) this.A[(o + x) * n + o + y] = rng();
            }
        }
        this.generation = 0;
        this._edited();
    }

    /**
     * Pincel suave: suma una campana de radio `radius` en (cx, cy), o la borra.
     * @returns {boolean} si cambió algo
     */
    paint(cx, cy, radius, erase = false) {
        const n = this.n, A = this.A;
        let changed = false;
        for (let dx = -radius; dx <= radius; dx++) {
            const x = ((cx + dx) % n + n) % n;
            for (let dy = -radius; dy <= radius; dy++) {
                const d = Math.hypot(dx, dy) / radius;
                if (d > 1) continue;
                const i = x * n + (((cy + dy) % n + n) % n);
                const v = erase ? 0 : Math.max(A[i], 1 - d * d);
                if (v !== A[i]) {
                    A[i] = v;
                    changed = true;
                }
            }
        }
        if (changed) this._edited();
        return changed;
    }

    // ─── Paso ─────────────────────────────────────────────────────────────

    /** @returns {boolean} continued: false si el mundo quedó vacío y no puede revivir */
    step() {
        const A = this.A, U = this._U;
        this._conv.convolve(A, this._kernelSpectrum, U);

        const {T, m, s, gn} = this.params;
        const dt = 1 / T;
        const len = A.length;
        let mass = 0;
        if (gn === 1) {
            const k9 = 1 / (9 * s * s);
            for (let i = 0; i < len; i++) {
                const d = U[i] - m;
                const q = 1 - d * d * k9;
                const g = q > 0 ? q * q * q * q * 2 - 1 : -1;
                let v = A[i] + dt * g;
                v = v < 0 ? 0 : (v > 1 ? 1 : v);
                A[i] = v;
                mass += v;
            }
        } else if (gn === 2) {
            const k2 = 1 / (2 * s * s);
            for (let i = 0; i < len; i++) {
                const d = U[i] - m;
                let v = A[i] + dt * (Math.exp(-d * d * k2) * 2 - 1);
                v = v < 0 ? 0 : (v > 1 ? 1 : v);
                A[i] = v;
                mass += v;
            }
        } else {
            for (let i = 0; i < len; i++) {
                let v = A[i] + dt * (Math.abs(U[i] - m) <= s ? 1 : -1);
                v = v < 0 ? 0 : (v > 1 ? 1 : v);
                A[i] = v;
                mass += v;
            }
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

    /** Población = masa total Σ A, redondeada (la densidad es masa / n²). */
    getPopulation() {
        return Math.round(this.mass);
    }

    getInfo() {
        return {
            size: this.n,
            params: this.params,
            mass: this.mass,
            kernelTaps: this.kernelTaps,
            time: this.params ? this.generation / this.params.T : 0,
        };
    }

    // ─── Privados ─────────────────────────────────────────────────────────

    _allocate(size) {
        if (size < 4 || (size & (size - 1)) !== 0) throw new Error(`Lenia: ${size} no es potencia de 2`);
        this.n = size;
        this.A = new Float64Array(size * size);
        this._U = new Float64Array(size * size);
        this._conv = new RealConv2D(size);
        this._q = new Uint8Array(size * size);
        this._cols = Array.from({length: size}, (_, x) => this._q.subarray(x * size, (x + 1) * size));
        this.mass = 0;
        this._dirty = true;
    }

    /** Núcleo normalizado, centrado en el origen con wrap, y su espectro (real: núcleo par). */
    _buildKernel() {
        const n = this.n;
        const {R, b, kn} = this.params;
        if (2 * R + 1 > n) throw new Error(`Lenia: R=${R} no entra en ${n}²`);
        const core = KERNEL_CORES[kn];
        const B = b.length;
        const k = new Float64Array(n * n);
        let sum = 0, taps = 0;
        for (let dx = -R; dx <= R; dx++) {
            for (let dy = -R; dy <= R; dy++) {
                const r = Math.hypot(dx, dy) / R;
                if (r >= 1) continue;
                taps++;
                const Br = B * r;
                const v = b[Math.min(Math.floor(Br), B - 1)] * core(Math.min(Br % 1, 1));
                if (!v) continue;
                k[((dx + n) % n) * n + ((dy + n) % n)] = v;
                sum += v;
            }
        }
        if (sum > 0) for (let i = 0; i < k.length; i++) k[i] /= sum;
        this._kernelSpectrum = this._conv.kernelSpectrum(k);
        this.kernelTaps = taps;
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
    _edited() {
        let mass = 0;
        for (let i = 0; i < this.A.length; i++) mass += this.A[i];
        this.mass = mass;
        this._dirty = true;
        this._ctx.renderer?.markAllDirty();
    }

    /** Estado cuantizado a 0..255 (al día con A). */
    _quantized() {
        if (this._dirty) {
            const A = this.A, q = this._q;
            for (let i = 0; i < A.length; i++) q[i] = (A[i] * 255 + 0.5) | 0;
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
