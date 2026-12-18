/**
 * automaton-worker.js — Worker stateful con doble buffer.
 *
 * Protocolo de mensajes:
 *   → { type: 'init',   data: { gridFlat, width, height, rule, wrapX, wrapY, neighborOffsets, stableTiles } }
 *   → { type: 'step',   data: { count } }
 *   → { type: 'sync',   data: { gridFlat } }
 *   → { type: 'config', data: { wrapX?, wrapY? } }  — actualización en caliente sin reinit
 *   ← { type: 'ready' }
 *   ← { type: 'result', changedCells: ArrayBuffer, changedCount, population, generation }
 *   ← { type: 'error',  message }
 *
 * Grid: column-major. Índice plano: x * height + y.
 * Soporta grids rectangulares (width × height).
 */

'use strict';

// ─── Estado interno ───────────────────────────────────────────────────────────

let width = 0;
let height = 0;
let wrapX = true;
let wrapY = true;
let generation = 0;

/** Doble buffer — cada columna es una Uint8Array de longitud `height`. */
let frontGrid = null;
let backGrid = null;

// Indexadas por nº de vecinos: 441 cubre la caja Moore de radio 10 (igual que
// RuleEngine.LUT_SIZE); con 9 entradas los conteos ≥9 leían undefined.
const birthTable = new Uint8Array(441);
const survivalTable = new Uint8Array(441);

let _changedBuf = new Uint32Array(0);
let neighborOffsets = null;

/** Bloques estables del paso Moore r1 (StableTiles, configurado en init). */
let tiles = null;
/** Población del frontGrid, incremental: recuento completo solo en init/sync. */
let population = 0;
/** Nacimientos del último _runStep (población = += nacimientos − muertes). */
let _births = 0;
/** Lote de varios pasos: celdas cambiadas sin repetir (marca + lista, O(cambios)). */
let _dirtyMark = null;
let _dirtyList = null;
let isMoore1 = false;
let boxRadius = 0;

// Buffers de stepGeneric (ver countBox / countByOffsets)
let _counts = null;
let _vert = null;
let _run = null;

// ─── Inicialización ───────────────────────────────────────────────────────────

function init(data) {
    width = data.width;
    height = data.height;
    // Backward-compat: acepta wrapEdges boolean o wrapX/wrapY separados
    if (data.wrapX !== undefined) {
        wrapX = data.wrapX;
        wrapY = data.wrapY;
    } else {
        wrapX = wrapY = data.wrapEdges !== false;
    }
    generation = data.generation ?? 0;

    birthTable.fill(0);
    survivalTable.fill(0);
    for (const n of data.rule.birth) birthTable[n] = 1;
    for (const n of data.rule.survival) survivalTable[n] = 1;

    neighborOffsets = data.neighborOffsets;
    isMoore1 = data.neighborOffsets.length === 8 &&
        data.neighborOffsets.every(o => Math.abs(o.dx) <= 1 && Math.abs(o.dy) <= 1);
    boxRadius = boxRadiusOf(neighborOffsets);
    _counts = null;

    // Construir grid column-major desde flatGrid (índice plano x*height+y)
    const flat = new Uint8Array(data.gridFlat);
    frontGrid = [];
    backGrid = [];
    for (let x = 0; x < width; x++) {
        frontGrid.push(new Uint8Array(height));
        backGrid.push(new Uint8Array(height));
        const base = x * height;
        for (let y = 0; y < height; y++) {
            frontGrid[x][y] = flat[base + y];
        }
    }

    _changedBuf = new Uint32Array(width * height);
    _dirtyMark = new Uint8Array(width * height);
    _dirtyList = new Uint32Array(width * height);
    population = _countPopulation();
    tiles = new StableTiles(data.stableTiles);

    self.postMessage({type: 'ready'});
}

// ─── Sincronización tras edición manual ───────────────────────────────────────

function sync(data) {
    if (!frontGrid) return;
    const flat = new Uint8Array(data.gridFlat);
    for (let x = 0; x < width; x++) {
        const base = x * height;
        const col = frontGrid[x];
        for (let y = 0; y < height; y++) {
            col[y] = flat[base + y];
        }
    }
    // Grid editado en el hilo principal: población y bloques estables desde cero
    population = _countPopulation();
    tiles.invalidate();
}

// ─── Paso de simulación ───────────────────────────────────────────────────────

/**
 * Ejecuta `count` pasos (default 1) y devuelve el resultado agregado.
 *
 * Con count > 1, acumula los índices de celdas cambiadas de todos los
 * pasos en un Set, de modo que el renderer sólo repinta las que difieren
 * del estado previo (no cada transición intermedia). La población se
 * calcula una sola vez sobre el estado final.
 *
 * Esto hace efectivos los niveles de velocidad 7–10 (2/4/8/16 pasos/frame)
 * incluso con grids grandes donde el worker es obligatorio.
 */
function step(count) {
    if (!frontGrid) return;
    count = (count > 1) ? count : 1;

    if (count === 1) {
        _stepSingle();
        return;
    }

    // Múltiples pasos: índices únicos con marca + lista persistentes. Proporcional a
    // los cambios (antes: un mapa nuevo del tamaño del grid y recorrerlo entero, que
    // dominaba el lote cuando los bloques estables dejan el paso en ~1 ms).
    const mark = _dirtyMark, list = _dirtyList;
    let dirtyCount = 0;

    for (let s = 0; s < count; s++) {
        const changed = _runStep();
        for (let i = 0; i < changed; i++) {
            const idx = _changedBuf[i];
            if (!mark[idx]) {
                mark[idx] = 1;
                list[dirtyCount++] = idx;
            }
        }
    }
    for (let i = 0; i < dirtyCount; i++) mark[list[i]] = 0;

    _emitResult(list, dirtyCount);
}

/** Camino rápido: un único paso, sin overhead de acumulación. */
function _stepSingle() {
    _emitResult(_changedBuf, _runStep());
}

/**
 * Emite el resultado: `count` índices de `list` con su estado final.
 * @param {Uint32Array} list
 * @param {number} count
 */
function _emitResult(list, count) {
    const transferBuf = list.buffer.slice(0, count * 4);
    const valuesBuf = _buildChangedValues(list, count);
    self.postMessage(
        {
            type: 'result',
            changedCells: transferBuf,
            changedValues: valuesBuf.buffer,
            changedCount: count,
            population,
            generation
        },
        [transferBuf, valuesBuf.buffer]
    );
}

/**
 * Construye un Uint8Array con el nuevo estado (0 o 1) de cada celda de `list`.
 * Leído desde frontGrid tras el swap, refleja el estado definitivo del worker.
 * El receptor aplica grid[x][y] = values[i] en lugar de un toggle XOR, lo que
 * hace _applyResult inmune a ediciones concurrentes del hilo principal.
 * @param {Uint32Array} list
 * @param {number} count
 * @returns {Uint8Array}
 */
function _buildChangedValues(list, count) {
    const values = new Uint8Array(count);
    for (let i = 0; i < count; i++) {
        const idx = list[i];
        values[i] = frontGrid[(idx / height) | 0][idx % height];
    }
    return values;
}

/**
 * Ejecuta un único paso: calcula la nueva generación, hace swap de buffers
 * e incrementa generation.
 * @returns {number} celdas cambiadas en este paso
 */
function _runStep() {
    _births = 0;
    let changed;
    if (!isMoore1) {
        tiles.invalidate();   // sin bloques estables fuera del fastpath
        changed = stepGeneric();
    } else if (tiles.begin(frontGrid, backGrid, width, height, wrapX, wrapY)) {
        const r = stepMooreTiled(tiles, frontGrid, backGrid, wrapX, wrapY, width, height,
            birthTable, survivalTable, _changedBuf);
        tiles.end(frontGrid, backGrid, true);
        changed = r.changedCount;
        _births = r.births;
    } else {
        changed = wrapX && wrapY ? stepMoore1WrapBoth()
            : !wrapX && !wrapY ? stepMoore1WrapNone()
                : stepMoore1WrapPartial();
        tiles.end(frontGrid, backGrid, false);
    }
    population += 2 * _births - changed;   // + nacimientos − muertes

    const tmp = frontGrid;
    frontGrid = backGrid;
    backGrid = tmp;

    generation++;
    return changed;
}

/** Cuenta la población total del frontGrid (init y sync; el paso la lleva incremental). */
function _countPopulation() {
    let pop = 0;
    for (let x = 0; x < width; x++) {
        const col = frontGrid[x];
        for (let y = 0; y < height; y++) {
            if (col[y]) pop++;
        }
    }
    return pop;
}


// ─── Bloques estables ─────────────────────────────────────────────────────────
// Copia de scripts/core/stable-tiles.js (este worker es un script clásico y no
// puede importarla): mantenerla sincronizada.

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

// ─── Fastpath Moore radio-1, wrap en ambos ejes ───────────────────────────────

function stepMoore1WrapBoth() {
    let changedCount = 0;

    for (let x = 0; x < width; x++) {
        const xm = x === 0 ? width - 1 : x - 1;
        const xp = x === width - 1 ? 0 : x + 1;
        const colM = frontGrid[xm];
        const col = frontGrid[x];
        const colP = frontGrid[xp];
        const out = backGrid[x];

        for (let y = 0; y < height; y++) {
            const ym = y === 0 ? height - 1 : y - 1;
            const yp = y === height - 1 ? 0 : y + 1;

            const n = colM[ym] + colM[y] + colM[yp]
                + col[ym] + col[yp]
                + colP[ym] + colP[y] + colP[yp];

            const cur = col[y];
            const next = cur ? survivalTable[n] : birthTable[n];
            out[y] = next;
            if (next !== cur) {
                _changedBuf[changedCount++] = x * height + y;
                _births += next;
            }
        }
    }
    return changedCount;
}

// ─── Fastpath Moore radio-1, sin wrap ────────────────────────────────────────

function stepMoore1WrapNone() {
    let changedCount = 0;

    for (let x = 0; x < width; x++) {
        const out = backGrid[x];
        for (let y = 0; y < height; y++) {
            let n = 0;
            for (let dx = -1; dx <= 1; dx++) {
                const nx = x + dx;
                if (nx < 0 || nx >= width) continue;
                const ncol = frontGrid[nx];
                for (let dy = -1; dy <= 1; dy++) {
                    if (dx === 0 && dy === 0) continue;
                    const ny = y + dy;
                    if (ny >= 0 && ny < height) n += ncol[ny];
                }
            }
            const cur = frontGrid[x][y];
            const next = cur ? survivalTable[n] : birthTable[n];
            out[y] = next;
            if (next !== cur) {
                _changedBuf[changedCount++] = x * height + y;
                _births += next;
            }
        }
    }
    return changedCount;
}

// ─── Fastpath Moore radio-1, wrap parcial (H o V) ────────────────────────────

function stepMoore1WrapPartial() {
    let changedCount = 0;

    for (let x = 0; x < width; x++) {
        const xm = wrapX ? (x === 0 ? width - 1 : x - 1) : x - 1;
        const xp = wrapX ? (x === width - 1 ? 0 : x + 1) : x + 1;
        const colM = (xm >= 0) ? frontGrid[xm] : null;
        const col = frontGrid[x];
        const colP = (xp < width) ? frontGrid[xp] : null;
        const out = backGrid[x];

        for (let y = 0; y < height; y++) {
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

            const cur = col[y];
            const next = cur ? survivalTable[n] : birthTable[n];
            out[y] = next;
            if (next !== cur) {
                _changedBuf[changedCount++] = x * height + y;
                _births += next;
            }
        }
    }
    return changedCount;
}

// ─── Genérico para vecindades no-Moore-1 ─────────────────────────────────────

/**
 * Cuenta los vecinos de todo el grid (caja Moore: O(N) para cualquier radio;
 * otros offsets: O(N·K) sin módulos) y aplica la regla. Mismo esquema que
 * NeighborhoodCalculator.countAll + RuleEngine.nextGenerationFromCounts.
 */
function stepGeneric() {
    const total = width * height;
    if (!_counts || _counts.length !== total) {
        _counts = new Uint16Array(total);
        _vert = null;
        _run = null;
    }
    const r = boxRadius;
    if (r > 0 && r < width && r < height) {
        if (!_vert) {
            _vert = new Uint8Array(total);
            _run = new Uint16Array(height);
        }
        countBox(frontGrid, width, height, r, wrapX, wrapY, _vert, _run, _counts);
    } else {
        countByOffsets(frontGrid, width, height, neighborOffsets, wrapX, wrapY, _counts);
    }

    let changedCount = 0;
    for (let x = 0; x < width; x++) {
        const col = frontGrid[x];
        const out = backGrid[x];
        const base = x * height;
        for (let y = 0; y < height; y++) {
            const cur = col[y];
            const n = _counts[base + y];
            const next = cur ? survivalTable[n] : birthTable[n];
            out[y] = next;
            if (next !== cur) {
                _changedBuf[changedCount++] = base + y;
                _births += next;
            }
        }
    }
    return changedCount;
}

// ─── Conteo de vecinos de todo el grid ───────────────────────────────────────
// Copia de las funciones de scripts/core/neighborhood-calculator.js (este
// worker es un script clásico y no puede importarlas): mantenerlas sincronizadas.

/**
 * Radio r si los offsets son exactamente la caja Moore (2r+1)² sin el centro,
 * 0 si no. Habilita la suma de caja de countBox() también para vecindades custom.
 * @param {Array<{dx:number,dy:number}>} offsets
 * @returns {number}
 */
function boxRadiusOf(offsets) {
    let r = 0;
    for (const {dx, dy} of offsets) r = Math.max(r, Math.abs(dx), Math.abs(dy));
    if (r === 0 || offsets.length !== (2 * r + 1) ** 2 - 1) return 0;
    const seen = new Set();
    for (const {dx, dy} of offsets) {
        if (dx === 0 && dy === 0) return 0;
        seen.add(dx + ',' + dy);
    }
    return seen.size === offsets.length ? r : 0;
}

/**
 * Vecinos en la caja Moore de radio r (sin la celda propia), separable:
 *   1. vert[x·h+y] = Σ grid[x][y+dy], dy ∈ [−r, r]   — ventana deslizante por columna
 *   2. out = Σ vert[x+dx][y], dx ∈ [−r, r], − grid[x][y] — ventana deslizante sobre columnas
 * O(N) para cualquier r. Requiere r < width y r < height (un solo ajuste de wrap
 * por borde de ventana); con wrap y ventana mayor que el eje, una celda se cuenta
 * tantas veces como aparece en la ventana, igual que los offsets con módulo.
 */
function countBox(grid, w, h, r, wrapX, wrapY, vert, run, out) {
    // 1. Suma vertical por columna
    for (let x = 0; x < w; x++) {
        const col = grid[x];
        const base = x * h;
        let s = 0;
        for (let dy = -r; dy <= r; dy++) {
            let y = dy;
            if (y < 0) {
                if (!wrapY) continue;
                y += h;
            } else if (y >= h) {
                if (!wrapY) continue;
                y -= h;
            }
            s += col[y];
        }
        for (let y = 0; y < h; y++) {
            vert[base + y] = s;
            const enter = y + r + 1;   // fila que entra al avanzar a y+1
            const leave = y - r;       // fila que sale
            if (enter < h) s += col[enter];
            else if (wrapY) s += col[enter - h];
            if (leave >= 0) s -= col[leave];
            else if (wrapY) s -= col[leave + h];
        }
    }

    // 2. Suma horizontal deslizante; run[y] = Σ vert de las columnas de la ventana
    run.fill(0);
    for (let dx = -r; dx <= r; dx++) {
        let x = dx;
        if (x < 0) {
            if (!wrapX) continue;
            x += w;
        } else if (x >= w) {
            if (!wrapX) continue;
            x -= w;
        }
        const b = x * h;
        for (let y = 0; y < h; y++) run[y] += vert[b + y];
    }
    for (let x = 0; x < w; x++) {
        const col = grid[x];
        const base = x * h;
        for (let y = 0; y < h; y++) out[base + y] = run[y] - col[y];

        let enter = x + r + 1;
        let leave = x - r;
        if (enter >= w) enter = wrapX ? enter - w : -1;
        if (leave < 0) leave = wrapX ? leave + w : -1;
        if (enter >= 0) {
            const b = enter * h;
            for (let y = 0; y < h; y++) run[y] += vert[b + y];
        }
        if (leave >= 0) {
            const b = leave * h;
            for (let y = 0; y < h; y++) run[y] -= vert[b + y];
        }
    }
}

/**
 * Vecinos para offsets arbitrarios: por cada offset suma la columna fuente
 * desplazada sobre todo el grid. El wrap se resuelve una vez por columna (dx)
 * y partiendo el rango de y en tramos (dy), sin módulos en el bucle interno.
 */
function countByOffsets(grid, w, h, offsets, wrapX, wrapY, out) {
    out.fill(0);
    for (const o of offsets) {
        const dx = o.dx;
        let dy = o.dy;
        if (wrapY) dy %= h;                  // |dy| < h
        else if (dy >= h || dy <= -h) continue;
        const lo = Math.max(0, -dy);         // y + dy ∈ [0, h) para y ∈ [lo, hi)
        const hi = Math.min(h, h - dy);

        for (let x = 0; x < w; x++) {
            let sx = x + dx;
            if (sx < 0 || sx >= w) {
                if (!wrapX) continue;
                sx = ((sx % w) + w) % w;
            }
            const src = grid[sx];
            const base = x * h;
            for (let y = lo; y < hi; y++) out[base + y] += src[y + dy];
            if (wrapY) {
                for (let y = 0; y < lo; y++) out[base + y] += src[y + dy + h];
                for (let y = hi; y < h; y++) out[base + y] += src[y + dy - h];
            }
        }
    }
}

// ─── Actualización de configuración en caliente ───────────────────────────────

/**
 * Actualiza parámetros de simulación sin reinicializar el grid.
 * Actualmente soporta:
 *   - wrapEdges {boolean} — activa/desactiva modo toroidal
 *
 * Aplicar en caliente es seguro porque el worker está idle entre pasos:
 * el manager solo envía 'config' cuando no está procesando un 'step'.
 *
 * @param {Object} data
 * @param {boolean} [data.wrapEdges]
 */
function configure(data) {
    // Acepta wrapX/wrapY explícitos o wrapEdges boolean (backward-compat)
    if (data.wrapX !== undefined) {
        wrapX = data.wrapX;
        wrapY = data.wrapY !== undefined ? data.wrapY : data.wrapX;
    } else if (data.wrapEdges !== undefined) {
        wrapX = wrapY = data.wrapEdges;
    }
    tiles?.invalidate();   // otro wrap, otra regla en los bordes
}

// ─── Dispatcher de mensajes ───────────────────────────────────────────────────

self.onmessage = function (e) {
    try {
        const {type, data} = e.data;
        if (type === 'init') init(data);
        else if (type === 'step') step(data?.count);
        else if (type === 'sync') sync(data);
        else if (type === 'config') configure(data);
        else self.postMessage({type: 'error', message: `Unknown type: ${type}`});
    } catch (err) {
        self.postMessage({type: 'error', message: err.message});
    }
};