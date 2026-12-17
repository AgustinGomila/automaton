/**
 * TriangleStepWasm — paso de Triangle en WebAssembly SIMD (16 triángulos por instrucción).
 *
 * Fuente: triangle-step.wat (mismo directorio). El binario va embebido en base64; al
 * cambiar el WAT: `wat2wasm --enable-simd triangle-step.wat -o triangle-step.wasm` y
 * pegar el base64 nuevo en WASM_BASE64.
 *
 * Cada instancia tiene su propia WebAssembly.Memory con tres grids (visible, siguiente
 * y twin del destroboscopio), una columna cero (vecino fuera del borde sin wrap) y la
 * lista de celdas cambiadas. Los grids se exponen como arrays de columnas
 * (Uint8Array sobre la memoria, layout grid[q][r]): el resto del código —renderer,
 * edición, sincronización— los usa como siempre, y el paso los lee sin copiarlos.
 * Una memoria por tamaño: al redimensionar, las columnas del grid anterior siguen
 * válidas mientras se copian (un memory.grow las invalidaría).
 *
 * Si WebAssembly SIMD no está disponible, create() devuelve null y TriangleEngine usa
 * el paso en JS.
 */
class TriangleStepWasm {
    static WASM_BASE64 =
        'AGFzbQEAAAABDgFgCX9/f39/f39/fwF/Ag8BA2VudgZtZW1vcnkCAAEDAgEABwgBBHN0ZXAAAAq3AwG0AwIKfwR7IAj9AAQAIRNBACEPQQAhCQJAA0AgCSAETw0BIAAgCSAGbGohCiABIAkgBmxqIQ0gCUEASwR/IAogBmsFIAcEfyAAIARBAWsgBmxqBSACCwshCyAJIARBAWtJBH8gCiAGagUgBwR/IAAFIAILCyEMIApBAWsgBwR/IAogBUEBa2otAAAFQQALOgAAIAogBWogBwR/IAotAAAFQQALOgAAIAlBAXEEe/0MAP8A/wD/AP8A/wD/AP8A/wX9DP8A/wD/AP8A/wD/AP8A/wALIRQgCUEQdCERQQAhDgJAA0AgDiAFTw0BIAogDmr9AAQAIRUgEyAVQQL9ayALIA5q/QAEACAMIA5q/QAEAP1uIAogDmpBAWr9AAQAIAogDmpBAWv9AAQAIBT9Uv1u/W79DiEWIA0gDmogFv0LBAAgFiAV/VFBB/1r/WQhECAFIA5rIRIgEkEQSQRAIBBBASASdEEBa3EhEAsCQANAIBBFDQEgAyAPQQJ0aiARIA4gEGhqcjYCACAPQQFqIQ8gECAQQQFrcSEQDAALCyAOQRBqIQ4MAAsLIAlBAWohCQwACwsgDws=';

    /** Módulo compilado una vez: undefined = sin intentar, null = no disponible. */
    static _module = undefined;

    static _getModule() {
        if (TriangleStepWasm._module === undefined) {
            TriangleStepWasm._module = null;
            try {
                if (typeof WebAssembly === 'undefined') return null;
                const bytes = Uint8Array.from(atob(TriangleStepWasm.WASM_BASE64), (c) => c.charCodeAt(0));
                // validate() es false sin soporte de SIMD
                if (WebAssembly.validate(bytes)) TriangleStepWasm._module = new WebAssembly.Module(bytes);
            } catch (e) {
                console.debug('[TriangleStepWasm] No disponible:', e.message);
            }
        }
        return TriangleStepWasm._module;
    }

    /**
     * @param {number} w - columnas (q)
     * @param {number} h - filas (r)
     * @returns {TriangleStepWasm|null} null si WebAssembly SIMD no está disponible
     */
    static create(w, h) {
        const module = TriangleStepWasm._getModule();
        if (!module) return null;
        try {
            return new TriangleStepWasm(module, w, h);
        } catch (e) {
            console.debug('[TriangleStepWasm] No se pudo instanciar:', e.message);
            return null;
        }
    }

    constructor(module, w, h) {
        const align16 = (n) => (n + 15) & ~15;
        this.width = w;
        this.height = h;
        // Columnas alineadas a 16 con al menos 2 bytes libres para el padding vertical
        this.stride = align16(h + 2);

        // Layout: [tabla 16 | 3 grids con 16 bytes de margen a cada lado | columna cero | cambios]
        const gridBytes = 16 + w * this.stride + 16;
        let off = 0;
        this._tbl = off;
        off += 16;
        const gridBases = [];
        for (let i = 0; i < 3; i++) {
            gridBases.push(off + 16);
            off += gridBytes;
        }
        this._zero = off + 16;
        off += 16 + this.stride + 16;
        this._out = off;
        off += w * h * 4;

        const pages = Math.ceil(off / 65536);
        this._memory = new WebAssembly.Memory({initial: pages, maximum: pages});
        this._step = new WebAssembly.Instance(module, {env: {memory: this._memory}}).exports.step;

        const buffer = this._memory.buffer;
        /** Tres grids de columnas sobre la memoria: [visible, siguiente, twin]. */
        this.grids = gridBases.map((base) =>
            Array.from({length: w}, (_, q) => new Uint8Array(buffer, base + q * this.stride, h)));
        /** Celdas cambiadas del último paso, (q << 16) | r: una entrada por celda. */
        this.changed = new Uint32Array(buffer, this._out, w * h);
        this._table = new Uint8Array(buffer, this._tbl, 8);   // bytes 8..15 quedan en 0
    }

    /** true si `cols` es uno de los grids de esta instancia (no reemplazado por otro array). */
    owns(cols) {
        return cols.length === this.width && cols[0]?.buffer === this._memory.buffer;
    }

    /**
     * Aplica `table` de src → dst y escribe en `changed` las celdas que cambian, en el
     * mismo orden que el paso en JS. src y dst deben ser grids de esta instancia (owns).
     * @param {Uint8Array[]} src
     * @param {Uint8Array[]} dst
     * @param {Uint8Array} table - 8 entradas: regla[estado·4 + suma de vecinos]
     * @param {boolean} wrap
     * @returns {number} celdas cambiadas
     */
    step(src, dst, table, wrap) {
        this._table.set(table);
        return this._step(src[0].byteOffset, dst[0].byteOffset, this._zero, this._out,
            this.width, this.height, this.stride, wrap ? 1 : 0, this._tbl);
    }
}

export {TriangleStepWasm};
