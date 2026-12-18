/**
 * scripts/core/stable-tiles.js
 *
 * StableTiles — salteo de bloques estables en el paso Moore radio 1.
 *
 * El grid se divide en bloques de 2^shift × 2^shift celdas. La regla es local: si un
 * bloque y sus 8 vecinos están igual que dos generaciones atrás, la próxima generación
 * del bloque es igual a la anterior. Y la anterior ya está en el back buffer (el doble
 * buffer guarda las dos últimas generaciones), así que el bloque no se calcula. Cubre
 * lo quieto (período 1) y lo que oscila con período 2, que es casi toda la "ceniza" de
 * Life: con solo período 1 los blinkers mantenían activo el 65–100% de los bloques.
 *
 * Modo de cada bloque en un paso:
 *   2 calcular  — él o un vecino cambió respecto de dos generaciones atrás (flag p2)
 *   1 comparar  — no se calcula, pero cambió en el último paso (flag p1, oscila): sus
 *                 cambios para el renderer salen de comparar los dos buffers
 *   0 saltear   — quieto
 *
 * Los flags solo valen si los buffers guardan dos generaciones consecutivas de la regla
 * actual. Lo rompe cualquier escritura fuera del paso: el core llama a invalidate()
 * (setCell, clear, ediciones masivas vía invalidatePopulation), RuleEngine al cambiar
 * la regla, y begin() detecta solo los cambios de tamaño, de wrap y de buffers
 * (resize, shift, deserialize). Tras invalidar: un paso
 * denso (todo el grid, sin flags) rehace el historial y el siguiente es un sondeo
 * (paso por bloques con todo en "calcular") que vuelve a generar flags.
 *
 * Con mucha actividad el paso por bloques cuesta más que el denso (compara cada celda
 * con el back buffer): sobre DENSE_FRACTION de bloques a calcular se pasa al denso y
 * se sondea cada PROBE_INTERVAL pasos.
 *
 * Solo el hilo principal: el worker (grids grandes) usa el paso empaquetado en bits
 * (stepMoore1Packed), más rápido con actividad alta y baja.
 */
class StableTiles {
    /**
     * @param {{shift: number, denseFraction: number, probeInterval: number}} config
     */
    constructor({shift, denseFraction, probeInterval}) {
        this.shift = shift;
        this.denseFraction = denseFraction;
        this.probeInterval = probeInterval;
        this.width = 0;
        this.height = 0;
        this.wrapX = false;
        this.wrapY = false;
        this.tilesX = 0;
        this.tilesY = 0;
        this.mode = null;   // Uint8Array, índice tx·tilesY + ty
        this.p1 = null;     // cambió en el último paso
        this.p2 = null;     // distinto de dos generaciones atrás
        this._tmp = null;
        this.runs = null;   // tramos [y0, y1, modo] de una columna de bloques
        this._lastIn = null;
        this._lastOut = null;
        this._history = false;      // out guarda la generación anterior a current
        this._flagsValid = false;   // p1/p2 son del último paso
        this._denseLeft = 0;        // pasos densos antes del próximo sondeo
        /** Fracción de bloques calculados en el último paso por bloques (diagnóstico). */
        this.computeFraction = 1;
    }

    /** El grid cambió fuera del paso: el historial de los buffers ya no vale. */
    invalidate() {
        this._history = false;
        this._flagsValid = false;
        this._denseLeft = 0;
    }

    /**
     * Decide cómo es el próximo paso y, si es por bloques, deja listo `mode`.
     * @param {Uint8Array[]} current — grid de entrada
     * @param {Uint8Array[]} out     — back buffer (guarda la generación anterior)
     * @returns {boolean} true: paso por bloques (stepMooreTiled); false: paso denso
     */
    begin(current, out, width, height, wrapX, wrapY) {
        if (width !== this.width || height !== this.height) this._resize(width, height);
        if (wrapX !== this.wrapX || wrapY !== this.wrapY) {
            // Cambió la función de transición en los bordes (como un cambio de regla):
            // la generación del back buffer ya no es la que daría la regla actual
            this.wrapX = wrapX;
            this.wrapY = wrapY;
            this.invalidate();
        }
        // Los buffers tienen que ser los del paso anterior, intercambiados
        if (current !== this._lastOut || out !== this._lastIn) this.invalidate();

        if (!this._flagsValid) {
            if (this._history && this._denseLeft <= 0) {
                this.mode.fill(2);   // sondeo: todo se calcula y genera flags
                this.computeFraction = 1;
                return true;
            }
            this._denseLeft--;
            return false;
        }

        if (this._plan() >= this.denseFraction) {
            this._denseLeft = this.probeInterval - 1;
            this._flagsValid = false;
            return false;
        }
        return true;
    }

    /**
     * Cierra el paso (después de calcularlo, antes del swap).
     * @param {boolean} tiled — el paso fue por bloques (generó flags)
     */
    end(current, out, tiled) {
        this._lastIn = current;
        this._lastOut = out;
        this._history = true;
        this._flagsValid = tiled;
    }

    _resize(width, height) {
        this.width = width;
        this.height = height;
        this.tilesX = Math.ceil(width / (1 << this.shift));
        this.tilesY = Math.ceil(height / (1 << this.shift));
        const n = this.tilesX * this.tilesY;
        this.mode = new Uint8Array(n);
        this.p1 = new Uint8Array(n);
        this.p2 = new Uint8Array(n);
        this._tmp = new Uint8Array(n);
        this.runs = new Int32Array(this.tilesY * 3);
        this.invalidate();
    }

    /**
     * mode = calcular si algún bloque de la vecindad 3×3 tiene p2 (dilatación
     * separable: vertical a _tmp, después horizontal); si no, comparar si tiene p1.
     * @returns {number} fracción de bloques a calcular
     */
    _plan() {
        const {tilesX: tw, tilesY: th, p1, p2, mode, wrapX, wrapY} = this;
        const tmp = this._tmp;
        for (let tx = 0; tx < tw; tx++) {
            const b = tx * th;
            for (let ty = 0; ty < th; ty++) {
                let v = p2[b + ty];
                if (ty > 0) v |= p2[b + ty - 1]; else if (wrapY) v |= p2[b + th - 1];
                if (ty < th - 1) v |= p2[b + ty + 1]; else if (wrapY) v |= p2[b];
                tmp[b + ty] = v;
            }
        }
        let compute = 0;
        for (let tx = 0; tx < tw; tx++) {
            const b = tx * th;
            const bm = tx > 0 ? b - th : (wrapX ? (tw - 1) * th : -1);
            const bp = tx < tw - 1 ? b + th : (wrapX ? 0 : -1);
            for (let ty = 0; ty < th; ty++) {
                let v = tmp[b + ty];
                if (bm >= 0) v |= tmp[bm + ty];
                if (bp >= 0) v |= tmp[bp + ty];
                mode[b + ty] = v ? 2 : p1[b + ty];
                compute += v;
            }
        }
        this.computeFraction = compute / (tw * th);
        return this.computeFraction;
    }
}

/**
 * Paso Moore radio 1 por bloques (modos de StableTiles). Misma regla, mismo orden de
 * celdas cambiadas (columna a columna, y creciente) y mismos totales que el paso denso.
 * Escribe p1/p2 de los bloques que recorre.
 *
 * @param {StableTiles}  tiles
 * @param {Uint8Array[]} grid  — entrada, column-major
 * @param {Uint8Array[]} out   — back buffer: generación anterior, se sobrescribe
 * @param {Uint8Array}   bLUT  — nacimiento por conteo
 * @param {Uint8Array}   sLUT  — supervivencia por conteo
 * @param {Uint32Array}  buf   — índices x·height + y de las celdas cambiadas
 * @returns {{changedCount: number, births: number, deaths: number}}
 */
function stepMooreTiled(tiles, grid, out, wrapX, wrapY, width, height, bLUT, sLUT, buf) {
    const {shift, tilesX, tilesY: th, mode, p1, p2, runs} = tiles;
    const side = 1 << shift;
    p1.fill(0);
    p2.fill(0);
    let changedCount = 0, births = 0, deaths = 0;

    for (let tx = 0; tx < tilesX; tx++) {
        // Tramos de bloques consecutivos con el mismo modo (los "saltear" no entran)
        const tb = tx * th;
        let nr = 0;
        for (let ty = 0; ty < th;) {
            const m = mode[tb + ty];
            const start = ty;
            while (ty < th && mode[tb + ty] === m) ty++;
            if (m) {
                runs[nr++] = start << shift;
                runs[nr++] = Math.min(height, ty << shift);
                runs[nr++] = m;
            }
        }
        if (nr === 0) continue;

        const x1 = Math.min(width, (tx + 1) << shift);
        for (let x = tx << shift; x < x1; x++) {
            const xm = wrapX ? (x === 0 ? width - 1 : x - 1) : x - 1;
            const xp = wrapX ? (x === width - 1 ? 0 : x + 1) : x + 1;
            const colM = (xm >= 0) ? grid[xm] : null;
            const col = grid[x];
            const colP = (xp < width) ? grid[xp] : null;
            const o = out[x];
            const base = x * height;

            for (let k = 0; k < nr; k += 3) {
                const y0 = runs[k], y1 = runs[k + 1];
                if (runs[k + 2] === 1) {
                    // Oscila: la próxima generación es la anterior, ya en `out`
                    for (let y = y0; y < y1; y++) {
                        const current = col[y];
                        if (o[y] !== current) {
                            buf[changedCount++] = base + y;
                            p1[tb + (y >> shift)] = 1;
                            if (current === 0) births++; else deaths++;
                        }
                    }
                    continue;
                }
                for (let y = y0; y < y1; y++) {
                    const ym = wrapY ? (y === 0 ? height - 1 : y - 1) : y - 1;
                    const yp = wrapY ? (y === height - 1 ? 0 : y + 1) : y + 1;
                    const ymOk = ym >= 0, ypOk = yp < height;

                    let n = 0;
                    if (colM) {
                        if (ymOk) n += colM[ym];
                        n += colM[y];
                        if (ypOk) n += colM[yp];
                    }
                    if (ymOk) n += col[ym];
                    if (ypOk) n += col[yp];
                    if (colP) {
                        if (ymOk) n += colP[ym];
                        n += colP[y];
                        if (ypOk) n += colP[yp];
                    }

                    const current = col[y];
                    const next = current ? sLUT[n] : bLUT[n];
                    if (next !== o[y]) {
                        o[y] = next;
                        p2[tb + (y >> shift)] = 1;
                    }
                    if (next !== current) {
                        buf[changedCount++] = base + y;
                        p1[tb + (y >> shift)] = 1;
                        if (current === 0) births++; else deaths++;
                    }
                }
            }
        }
    }
    return {changedCount, births, deaths};
}

export {StableTiles, stepMooreTiled};
