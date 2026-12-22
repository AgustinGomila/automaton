/**
 * Automaton3DStepWasm — paso del modo 3D en WebAssembly SIMD (16 celdas por instrucción),
 * para cubos y dodecaedros rómbicos.
 *
 * Fuente: automaton3d-step.wat (mismo directorio). El binario va embebido en base64; al
 * cambiar el WAT: `wat2wasm --enable-simd automaton3d-step.wat -o automaton3d-step.wasm` y
 * pegar el base64 nuevo en WASM_BASE64.
 *
 * Cada instancia tiene su propia WebAssembly.Memory con el estado, los conteos de vecinos
 * y la lista de cambios. Se exponen como typed arrays sobre la memoria: el motor (siembra,
 * bordes, regla) y el renderer los usan como siempre, y el paso los lee sin copiarlos.
 *
 * Si WebAssembly SIMD no está disponible, create() devuelve null y Automaton3DEngine usa
 * el paso en JS.
 */

/** Direcciones fijas de la memoria, como en el WAT. */
const BIRTH = 0, SURVIVE = 32, RESULT = 64, VOLUME = 80;

/** Entradas de cada tabla de la regla. */
const TABLE_SIZE = 32;

class Automaton3DStepWasm {
    static WASM_BASE64 =
        'AGFzbQEAAAABJQRgA3t7ewF7YAd/f39/f39/AX9gAn9/AGAJf39/f39/f39/AX8CDwEDZW52Bm1lbW9yeQIAAQMFBAABAgMHEQIEc2NhbgABBnNwcmVhZAADCsYFBBYAIAAgAv0OIAEgAkEQ/Q/9cf0O/VALpgMCBX8Pe0EA/QAEACEUQRD9AAQAIRVBIP0ABAAhFkEw/QAEACEXIAT9DyEYIAX9DyEZQQH9DyEaIAIhCSACIANBAnRqIQoCQANAIAcgA08NASAAIAdq/QAEACEMIAEgB2r9AAQAIQ0CQCAGIAwgDf1Q/VNFcQ0AIAz9DAAAAAAAAAAAAAAAAAAAAAD9IyEOIAwgGv0jIQ8gDiAUIBUgDRAA/U4hECAPIBYgFyANEAD9TyERIAwgGv1uIRIgEiASIBj9I/1PIA4gD/1Q/U8hEyATIBogECAPIBH9T/1Q/U79UCETIBMgESAZ/U79UCETIAAgB2ogE/0LBAAgCyAO/WRpIBP9DAAAAAAAAAAAAAAAAAAAAAD9I/1kaWtqIQsgEP1kIQgCQANAIAhFDQEgCSAHIAhoajYCACAJQQRqIQkgCCAIQQFrcSEIDAALCyAR/WQhCAJAA0AgCEUNASAKQQRrIQogCiAHIAhoajYCACAIIAhBAWtxIQgMAAsLCyAHQRBqIQcMAAsLQcAAIAogAmtBAnY2AgBBxAAgCzYCACAJIAJrQQJ2Cw8AIAAgACgCACABajYCAAv0AQEIfyABIQkgASELIAEgAkECdGohCiADIARsIQ8CQANAIAkgCk8NASAJKAIAIQwgDCADbiENIA0gBG4hDiAMIA0gA2xrQQFrIANBAmtJIA0gDiAEbGtBAWsgBEECa0lxIA5BAWsgBUECa0lxBEAgACAMakEBayAPayEQIBAgA2sgCBACIBAgBxACIBAgA2ogCBACIBAgD2ohECAQIANrIAcQAiAQIAYQAiAQIANqIAcQAiAQIA9qIRAgECADayAIEAIgECAHEAIgECADaiAIEAIFIAsgDDYCACALQQRqIQsLIAlBBGohCQwACwsgCyABa0ECdgs=';

    /** Módulo compilado una vez: undefined = sin intentar, null = no disponible. */
    static _module = undefined;

    constructor(module, n) {
        this.n = n;
        this._state = VOLUME;
        // 16 bytes de margen: la suma por filas lee y escribe de a 4 bytes
        this._neighbors = this._state + n + 16;
        this._changes = this._neighbors + n + 16;
        const pages = Math.ceil((this._changes + 4 * n) / 65536);
        const memory = new WebAssembly.Memory({initial: pages, maximum: pages});
        const {scan, spread} = new WebAssembly.Instance(module, {env: {memory}}).exports;
        this._scan = scan;
        this._spread = spread;

        const buffer = memory.buffer;
        this.state = new Uint8Array(buffer, this._state, n);
        this.neighbors = new Uint8Array(buffer, this._neighbors, n);
        this.changes = new Int32Array(buffer, this._changes, n);
        this._birth = new Uint8Array(buffer, BIRTH, TABLE_SIZE);
        this._survive = new Uint8Array(buffer, SURVIVE, TABLE_SIZE);
        this._result = new Int32Array(buffer, RESULT, 2);
    }

    static _getModule() {
        if (Automaton3DStepWasm._module === undefined) {
            Automaton3DStepWasm._module = null;
            try {
                if (typeof WebAssembly === 'undefined') return null;
                const bytes = Uint8Array.from(atob(Automaton3DStepWasm.WASM_BASE64), (c) => c.charCodeAt(0));
                // validate() es false sin soporte de SIMD
                if (WebAssembly.validate(bytes)) Automaton3DStepWasm._module = new WebAssembly.Module(bytes);
            } catch (e) {
                console.debug('[Automaton3DStepWasm] No disponible:', e.message);
            }
        }
        return Automaton3DStepWasm._module;
    }

    /**
     * @param {number} n — celdas del volumen
     * @returns {Automaton3DStepWasm|null} null si WebAssembly SIMD no está disponible o si
     *   n no es múltiplo de 16 (los lados de la app lo son)
     */
    static create(n) {
        const module = n % 16 === 0 ? Automaton3DStepWasm._getModule() : null;
        if (!module) return null;
        try {
            return new Automaton3DStepWasm(module, n);
        } catch (e) {
            console.debug('[Automaton3DStepWasm] No se pudo instanciar:', e.message);
            return null;
        }
    }

    /**
     * Aplica la regla a todo el volumen, sin tocar los conteos. En `changes` quedan las
     * nacidas en [0, born) y las que salieron del estado 1 en [diedFrom, n).
     * @param {{birth: Uint8Array, survive: Uint8Array, states: number}} rule
     * @param {boolean} skipEmpty — saltear los bloques vacíos (exige que no haya B0)
     * @returns {{born: number, diedFrom: number, population: number}} population: variación
     */
    scan({birth, survive, states}, skipEmpty) {
        for (let i = 0; i < TABLE_SIZE; i++) {
            this._birth[i] = birth[i] ? 0xFF : 0;
            this._survive[i] = survive[i] ? 0xFF : 0;
        }
        const born = this._scan(this._state, this._neighbors, this._changes, this.n,
            states, states > 2 ? 2 : 0, skipEmpty ? 1 : 0);
        return {born, diedFrom: this._result[0], population: this._result[1]};
    }

    /**
     * Suma `d` (±1) a los vecinos de las celdas interiores de `changes[from..to)` y junta
     * las de las caras desde `from`, para que el motor resuelva los bordes.
     * @param {{center: number, face: number, edge: number}} rows — vecinos por fila (ver WAT)
     * @returns {number} fin de las celdas de las caras: quedan en [from, fin)
     */
    spread(from, to, d, {sx, sy, sz}, {center, face, edge}) {
        return from + this._spread(this._neighbors, this._changes + 4 * from, to - from,
            sx, sy, sz, d * center, d * face, d * edge);
    }
}

export {Automaton3DStepWasm};
