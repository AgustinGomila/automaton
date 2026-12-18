/**
 * automaton-worker.js — Worker stateful con doble buffer.
 *
 * Protocolo de mensajes:
 *   → { type: 'init',   data: { gridFlat, width, height, rule, wrapX, wrapY, neighborOffsets } }
 *   → { type: 'step',   data: { count } }
 *   → { type: 'sync',   data: { gridFlat } }
 *   → { type: 'config', data: { wrapX?, wrapY? } }  — actualización en caliente sin reinit
 *   ← { type: 'ready' }
 *   ← { type: 'result', changedCells: ArrayBuffer, changedCount, population, generation }
 *   ← { type: 'error',  message }
 *
 * Grid: column-major. Índice plano: x * height + y.
 * Soporta grids rectangulares (width × height).
 *
 * Representación interna según la vecindad (hacia afuera, siempre índices planos):
 *   - Moore radio 1: empaquetado en bits, 32 celdas por palabra a lo largo de y
 *     (ver stepMoore1Packed). El grid es interno al worker: render y edición usan
 *     el grid de bytes del hilo principal, que recibe solo los cambios.
 *   - Resto: columnas Uint8Array con doble buffer (stepGeneric).
 */

'use strict';

// ─── Estado interno ───────────────────────────────────────────────────────────

let width = 0;
let height = 0;
let wrapX = true;
let wrapY = true;
let generation = 0;

/** Doble buffer del path genérico — cada columna es una Uint8Array de longitud `height`. */
let frontGrid = null;
let backGrid = null;

/**
 * Doble buffer empaquetado (Moore radio 1): palabra k de la columna x en
 * [x·_wpc + k], bit (y & 31) = celda y = 32k + (y & 31). Los bits de la última
 * palabra por encima de `height` quedan siempre en 0.
 */
let _cur = null;
let _next = null;
/** Suma vertical (arriba + centro + abajo) por palabra, 2 bits: _v0 bajo, _v1 alto. */
let _v0 = null;
let _v1 = null;
let _wpc = 0;          // palabras por columna
let _lastMask = -1;    // bits válidos de la última palabra de cada columna
/** Regla compilada a operaciones de bits (compilePackedRule). */
let _packedRule = null;

// Indexadas por nº de vecinos: 441 cubre la caja Moore de radio 10 (igual que
// RuleEngine.LUT_SIZE); con 9 entradas los conteos ≥9 leían undefined.
const birthTable = new Uint8Array(441);
const survivalTable = new Uint8Array(441);

let _changedBuf = new Uint32Array(0);
let neighborOffsets = null;

/** Población del grid, incremental: recuento completo solo en init/sync. */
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

    if (isMoore1) {
        _wpc = Math.ceil(height / 32);
        _lastMask = height % 32 === 0 ? -1 : (1 << (height % 32)) - 1;
        _cur = new Int32Array(width * _wpc);
        _next = new Int32Array(width * _wpc);
        _v0 = new Int32Array(width * _wpc);
        _v1 = new Int32Array(width * _wpc);
        _packedRule = compilePackedRule(data.rule.birth, data.rule.survival);
        frontGrid = backGrid = null;
    } else {
        frontGrid = [];
        backGrid = [];
        for (let x = 0; x < width; x++) {
            frontGrid.push(new Uint8Array(height));
            backGrid.push(new Uint8Array(height));
        }
        _cur = _next = _v0 = _v1 = null;
    }
    _loadFlat(new Uint8Array(data.gridFlat));

    _changedBuf = new Uint32Array(width * height);
    _dirtyMark = new Uint8Array(width * height);
    _dirtyList = new Uint32Array(width * height);
    population = _countPopulation();

    self.postMessage({type: 'ready'});
}

// ─── Sincronización tras edición manual ───────────────────────────────────────

function sync(data) {
    if (!frontGrid && !_cur) return;
    _loadFlat(new Uint8Array(data.gridFlat));
    population = _countPopulation();   // grid editado en el hilo principal
}

/** Carga el grid desde el formato plano (índice x·height + y) a la representación interna. */
function _loadFlat(flat) {
    if (isMoore1) {
        _cur.fill(0);
        for (let x = 0; x < width; x++) {
            const base = x * height, wb = x * _wpc;
            for (let y = 0; y < height; y++) {
                if (flat[base + y]) _cur[wb + (y >> 5)] |= 1 << (y & 31);
            }
        }
        return;
    }
    for (let x = 0; x < width; x++) frontGrid[x].set(flat.subarray(x * height, (x + 1) * height));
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
    if (!frontGrid && !_cur) return;   // sin init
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
    if (isMoore1) {
        for (let i = 0; i < count; i++) {
            const idx = list[i];
            const x = (idx / height) | 0, y = idx - x * height;
            values[i] = (_cur[x * _wpc + (y >> 5)] >>> (y & 31)) & 1;
        }
        return values;
    }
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
    if (isMoore1) {
        changed = stepMoore1Packed();
        const tmp = _cur;
        _cur = _next;
        _next = tmp;
    } else {
        changed = stepGeneric();
        const tmp = frontGrid;
        frontGrid = backGrid;
        backGrid = tmp;
    }
    population += 2 * _births - changed;   // + nacimientos − muertes

    generation++;
    return changed;
}

/** Cuenta la población total (init y sync; el paso la lleva incremental). */
function _countPopulation() {
    if (isMoore1) {
        let pop = 0;
        for (let i = 0; i < _cur.length; i++) pop += popcount32(_cur[i]);
        return pop;
    }
    let pop = 0;
    for (let x = 0; x < width; x++) {
        const col = frontGrid[x];
        for (let y = 0; y < height; y++) {
            if (col[y]) pop++;
        }
    }
    return pop;
}


// ─── Moore radio 1 empaquetado en bits ────────────────────────────────────────

/**
 * Compila una regla B/S a una función de bits sobre el total de la vecindad 3×3
 * con la célula incluida (0..9, en 4 bits s3 s2 s1 s0) y el estado actual c:
 * nace con total = b, sobrevive con total = s + 1. Una expresión por regla, sin
 * bucles ni ramas: 32 celdas por evaluación.
 * @param {number[]} birth
 * @param {number[]} survival
 * @returns {function(number, number, number, number, number): number}
 */
function compilePackedRule(birth, survival) {
    const terms = [];
    for (let t = 0; t <= 9; t++) {
        const b = birth.includes(t), s = t >= 1 && survival.includes(t - 1);
        if (!b && !s) continue;
        const eq = [t & 1 ? 's0' : '~s0', t & 2 ? 's1' : '~s1', t & 4 ? 's2' : '~s2', t & 8 ? 's3' : '~s3'].join(' & ');
        terms.push(b && s ? `(${eq})` : b ? `(${eq} & ~c)` : `(${eq} & c)`);
    }
    return new Function('s0', 's1', 's2', 's3', 'c', `return ${terms.length ? terms.join(' | ') : '0'};`);
}

/** Cantidad de bits en 1 de un entero de 32 bits. */
function popcount32(v) {
    v = v - ((v >>> 1) & 0x55555555);
    v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
    return (((v + (v >>> 4)) & 0x0F0F0F0F) * 0x01010101) >>> 24;
}

/**
 * Paso Moore radio 1 sobre el grid empaquetado, 32 celdas por operación (~12× el
 * paso por celda en una sopa de 1600×850):
 *   1. Por columna, suma vertical de 3 bits (y−1, y, y+1) en 2 bits (_v0, _v1),
 *      con los desplazamientos de y entre palabras y el wrap vertical.
 *   2. Por palabra, suma de las columnas x−1, x, x+1 → total 0..9 (4 bits) y la
 *      regla compilada. Los cambios salen de next ^ cur recorriendo solo sus bits
 *      en 1: misma lista y mismo orden que el paso por celda (x, luego y).
 * Escribe _next, _changedBuf y _births.
 * @returns {number} celdas cambiadas
 */
function stepMoore1Packed() {
    const cur = _cur, nxt = _next, v0 = _v0, v1 = _v1, wpc = _wpc, rule = _packedRule;
    const last = wpc - 1, topBit = (height - 1) & 31;

    for (let x = 0; x < width; x++) {
        const b = x * wpc;
        const wrapUp = wrapY ? (cur[b + last] >>> topBit) & 1 : 0;   // y = h−1 sobre y = 0
        const wrapDown = wrapY ? cur[b] & 1 : 0;                      // y = 0 bajo y = h−1
        for (let k = 0; k < wpc; k++) {
            const m = cur[b + k];
            const up = (m << 1) | (k > 0 ? cur[b + k - 1] >>> 31 : wrapUp);
            const down = k < last ? (m >>> 1) | (cur[b + k + 1] << 31) : (m >>> 1) | (wrapDown << topBit);
            const x1 = up ^ m;
            v0[b + k] = x1 ^ down;
            v1[b + k] = (up & m) | (down & x1);
        }
    }

    let n = 0, births = 0;
    for (let x = 0; x < width; x++) {
        const xm = x > 0 ? x - 1 : (wrapX ? width - 1 : -1);
        const xp = x < width - 1 ? x + 1 : (wrapX ? 0 : -1);
        const b = x * wpc, bm = xm * wpc, bp = xp * wpc;
        const base = x * height;
        for (let k = 0; k < wpc; k++) {
            const a0 = xm >= 0 ? v0[bm + k] : 0, a1 = xm >= 0 ? v1[bm + k] : 0;
            const b0 = v0[b + k], b1 = v1[b + k];
            const c0 = xp >= 0 ? v0[bp + k] : 0, c1 = xp >= 0 ? v1[bp + k] : 0;
            // Suma de tres números de 2 bits → s3 s2 s1 s0
            const t0 = a0 ^ b0;
            const s0 = t0 ^ c0, k0 = (a0 & b0) | (c0 & t0);
            const t1 = a1 ^ b1;
            const u = t1 ^ c1, k1 = (a1 & b1) | (c1 & t1);
            const s1 = u ^ k0, cc = u & k0;
            const c = cur[b + k];
            let next = rule(s0, s1, k1 ^ cc, k1 & cc, c);
            if (k === last) next &= _lastMask;
            nxt[b + k] = next;
            let diff = next ^ c;
            if (diff !== 0) {
                births += popcount32(diff & next);
                const yb = base + (k << 5);
                while (diff !== 0) {
                    const low = diff & -diff;
                    _changedBuf[n++] = yb + 31 - Math.clz32(low);
                    diff ^= low;
                }
            }
        }
    }
    _births = births;
    return n;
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