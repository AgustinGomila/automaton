/**
 * DirtySet — conjunto de índices de celda en [0, capacity) sin hashing.
 *
 * Lista densa Uint32Array (orden de inserción, crece al doble) + un flag
 * Uint8Array por celda: add/has O(1), clear O(size), recorrido secuencial
 * sobre `indices`. Reemplaza Set<number> en el dirty tracking de los
 * renderers, donde cada celda cambiada hace un add en el hot-path
 * (RD-2D 1600×850: ~92k marcas/frame → Set ~6.5 ms vs. DirtySet ~0.6 ms).
 *
 * Índices fuera de rango se ignoran: no corresponden a ninguna celda.
 */
class DirtySet {
    /** @param {number} capacity — nº de celdas del grid */
    constructor(capacity = 0) {
        this.reset(capacity);
    }

    /**
     * Redimensiona para un grid de `capacity` celdas y vacía el conjunto.
     * @param {number} capacity
     */
    reset(capacity) {
        this._flags = new Uint8Array(capacity);
        this._list = new Uint32Array(Math.max(1, Math.min(capacity, 1024)));
        this.size = 0;
    }

    /** @param {number} index */
    add(index) {
        if (!(index < this._flags.length) || this._flags[index]) return;
        this._flags[index] = 1;
        if (this.size === this._list.length) {
            const grown = new Uint32Array(this._list.length * 2);
            grown.set(this._list);
            this._list = grown;
        }
        this._list[this.size++] = index;
    }

    /** @param {number} index */
    has(index) {
        return this._flags[index] === 1;
    }

    clear() {
        const list = this._list;
        const flags = this._flags;
        for (let k = 0; k < this.size; k++) flags[list[k]] = 0;
        this.size = 0;
    }

    /**
     * Índices en orden de inserción. Vista sobre el buffer interno: válida
     * hasta el próximo add() o clear().
     * @returns {Uint32Array}
     */
    get indices() {
        return this._list.subarray(0, this.size);
    }
}

export {DirtySet};
