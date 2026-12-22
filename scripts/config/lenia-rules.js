/**
 * lenia-rules.js — Reglas y especies de Lenia (Chan, 2019).
 *
 * Regla en una línea, la notación de Chakazul/Lenia:
 *   R=13;T=10;b=1;m=0.15;s=0.015;kn=1;gn=1
 *   R  radio del núcleo en celdas          T  pasos por unidad de tiempo (dt = 1/T)
 *   b  alturas de los anillos del núcleo   m, s  centro (μ) y ancho (σ) del crecimiento
 *   kn núcleo: 1 polinomial · 2 exponencial · 3 escalón · 4 "life"
 *   gn crecimiento: 1 polinomial · 2 gaussiano · 3 escalón
 * Los índices son los de LeniaND.py, que corresponden a los datos de las especies.
 *
 * Especies: assets/lenia-species.json, selección de Chakazul/Lenia
 * (Python/animals.json, MIT, © 2018 Bert Chan). Celdas en RLE (Board.rle2arr):
 * '.' o 'b' = 0; 'A'..'X' = 1..24; 'o' = 255; 'p'..'y' + 'A'..'X' = 25..255;
 * un número repite el símbolo siguiente; '$' cierra la fila; '!' termina.
 * Valores / 255 → [0, 1].
 * Las 3D (assets/lenia3d-species.json, de Python/animals3D.json) usan el mismo RLE
 * con '%' para cerrar cada plano.
 */

/** Límites de la regla editable (los de las especies quedan holgados adentro). */
export const LENIA_LIMITS = Object.freeze({
    MIN_R: 1, MAX_R: 64,
    MIN_T: 1, MAX_T: 10000,
    MAX_PEAKS: 8,
});

export const KERNEL_NAMES = Object.freeze({1: 'polynomial', 2: 'exponential', 3: 'step', 4: 'life'});
/** Perfil de un anillo del núcleo, por kn (0 ≤ r < 1). Lo comparten Lenia 2D y 3D. */
export const KERNEL_CORES = Object.freeze({
    1: r => Math.pow(4 * r * (1 - r), 4),
    2: r => (r > 0 && r < 1) ? Math.exp(4 - 1 / (r * (1 - r))) : 0,
    3: r => (r >= 0.25 && r <= 0.75) ? 1 : 0,
    4: r => (r >= 0.25 && r <= 0.75) ? 1 : (r < 0.25 ? 0.5 : 0),
});

export const GROWTH_NAMES = Object.freeze({1: 'polynomial', 2: 'gaussian', 3: 'step'});

/** Error de regla con código traducible (claves lenia.error.<code> en i18n). */
export class LeniaRuleError extends Error {
    constructor(code, params = {}) {
        super(code);
        this.code = code;
        this.params = params;
    }
}

/** "1,1/3" → [1, 0.333…] (alturas de los anillos del núcleo). */
export function parsePeaks(text) {
    const peaks = String(text).split(',').map(t => {
        const [num, den] = t.trim().split('/').map(Number);
        return den !== undefined ? num / den : num;
    });
    if (!peaks.length || peaks.length > LENIA_LIMITS.MAX_PEAKS ||
        peaks.some(v => !Number.isFinite(v) || v < 0 || v > 1)) {
        throw new LeniaRuleError('peaks', {text});
    }
    return peaks;
}

/**
 * Normaliza los parámetros de una especie ({R, T, b, m, s, kn, gn} con b en texto).
 * @returns {{R:number, T:number, b:number[], bText:string, m:number, s:number, kn:number, gn:number}}
 */
export function normalizeParams(p) {
    const bText = String(p.b);
    return {R: p.R, T: p.T, b: parsePeaks(bText), bText, m: p.m, s: p.s, kn: p.kn ?? 1, gn: p.gn ?? 1};
}

/**
 * Parsea la regla en una línea: claves separadas por ';' (las comas son de b),
 * con espacios opcionales; las claves no distinguen mayúsculas. kn y gn valen 1
 * si se omiten.
 * @param {string} text
 * @returns {ReturnType<typeof normalizeParams>}
 * @throws {LeniaRuleError}
 */
export function parseLeniaRule(text) {
    const kv = {};
    for (const part of String(text).split(';')) {
        const m = part.trim().match(/^([a-z]+)\s*=\s*(.+)$/i);
        if (!part.trim()) continue;
        if (!m) throw new LeniaRuleError('format');
        kv[m[1].toLowerCase()] = m[2].trim();
    }
    for (const key of ['r', 't', 'b', 'm', 's']) {
        if (kv[key] === undefined) throw new LeniaRuleError('missing', {key: key === 'r' || key === 't' ? key.toUpperCase() : key});
    }
    const num = (key) => {
        const v = Number(kv[key]);
        if (!Number.isFinite(v)) throw new LeniaRuleError('number', {key});
        return v;
    };
    const R = num('r'), T = num('t'), m = num('m'), s = num('s');
    const kn = kv.kn === undefined ? 1 : num('kn');
    const gn = kv.gn === undefined ? 1 : num('gn');
    if (!Number.isInteger(R) || R < LENIA_LIMITS.MIN_R || R > LENIA_LIMITS.MAX_R) {
        throw new LeniaRuleError('radius', {min: LENIA_LIMITS.MIN_R, max: LENIA_LIMITS.MAX_R});
    }
    if (T < LENIA_LIMITS.MIN_T || T > LENIA_LIMITS.MAX_T) {
        throw new LeniaRuleError('time', {min: LENIA_LIMITS.MIN_T, max: LENIA_LIMITS.MAX_T});
    }
    if (s <= 0) throw new LeniaRuleError('sigma');
    if (!KERNEL_NAMES[kn]) throw new LeniaRuleError('kernel');
    if (!GROWTH_NAMES[gn]) throw new LeniaRuleError('growth');
    return normalizeParams({R, T, b: kv.b, m, s, kn, gn});
}

/** Regla en una línea: R=13;T=10;b=1;m=0.15;s=0.015;kn=1;gn=1 */
export function formatLeniaRule(p) {
    return `R=${p.R};T=${p.T};b=${p.bText};m=${p.m};s=${p.s};kn=${p.kn};gn=${p.gn}`;
}

/** Valor 0..255 de un token RLE (1 o 2 caracteres). */
function rleValue(c) {
    if (c === '.' || c === 'b') return 0;
    if (c === 'o') return 255;
    if (c.length === 1) return c.charCodeAt(0) - 65 + 1;
    return (c.charCodeAt(0) - 112) * 24 + (c.charCodeAt(1) - 65 + 25);
}

/**
 * Decodifica las celdas RLE de una especie 2D.
 * @param {string} st
 * @returns {{w: number, h: number, data: Float64Array}} row-major (y·w + x), como el archivo
 */
export function decodeLeniaCells(st) {
    const rows = [];
    let row = [];
    let last = '', count = '';
    for (const ch of st.replace(/!+$/, '') + '$') {
        if (ch >= '0' && ch <= '9') {
            count += ch;
        } else if ('pqrstuvwxy@'.includes(ch)) {
            last = ch;
        } else if (last + ch === '$') {
            rows.push(row);
            const extra = count ? parseInt(count, 10) - 1 : 0;
            for (let i = 0; i < extra; i++) rows.push([]);
            row = [];
            last = count = '';
        } else {
            const v = rleValue(last + ch) / 255;
            const times = count ? parseInt(count, 10) : 1;
            for (let i = 0; i < times; i++) row.push(v);
            last = count = '';
        }
    }
    const h = rows.length;
    const w = rows.reduce((max, r) => Math.max(max, r.length), 0);
    const data = new Float64Array(w * h);
    rows.forEach((r, y) => r.forEach((v, x) => (data[y * w + x] = v)));
    return {w, h, data};
}

/**
 * Decodifica las celdas RLE de una especie 3D: planos cerrados con '%'.
 * @param {string} st
 * @returns {{w: number, h: number, d: number, data: Float64Array}} data[x + w·(y + h·z)]
 */
export function decodeLeniaCells3D(st) {
    // El número del cierre de plano repite también el de fila (rle2arr), pero solo
    // agrega filas vacías al final: basta con los planos vacíos que saltea
    const planes = [];
    for (const [, body, count] of st.replace(/!+$/, '').concat('%').matchAll(/([^%]*?)(\d*)%/g)) {
        planes.push(decodeLeniaCells(body));
        for (let i = 1; i < Number(count || 1); i++) planes.push(decodeLeniaCells(''));
    }
    const w = Math.max(...planes.map(p => p.w)), h = Math.max(...planes.map(p => p.h)), d = planes.length;
    const data = new Float64Array(w * h * d);
    planes.forEach((p, z) => {
        for (let y = 0; y < p.h; y++) {
            data.set(p.data.subarray(y * p.w, (y + 1) * p.w), w * (y + h * z));
        }
    });
    return {w, h, d, data};
}

/**
 * Ancho y alto del mundo para un lado mayor `long` y una proporción 2^shift:1
 * (shift > 0 apaisado, < 0 vertical, 0 cuadrado). Ambos potencia de 2.
 * @returns {{width: number, height: number}}
 */
export function worldDims(long, shift = 0) {
    return shift >= 0
        ? {width: long, height: long >> shift}
        : {width: long >> -shift, height: long};
}

/**
 * Proporción 2^shift:1 más cercana a un área (escala logarítmica), entre
 * −maxShift y maxShift: 2,6:1 → 1 (2:1); 1,3:1 → 0 (cuadrado).
 * @param {{w: number, h: number}|null} area
 */
export function aspectShiftFor(area, maxShift = 2) {
    if (!area || !(area.w > 0) || !(area.h > 0)) return 0;
    const shift = Math.round(Math.log2(area.w / area.h));
    return Math.max(-maxShift, Math.min(maxShift, shift));
}

/**
 * Mundo que da aire a una especie con la proporción pedida: el lado menor es al
 * menos el doble de lo que ocupan su patrón o su núcleo (y al menos `min`), con el
 * lado mayor hasta `max`. Si con esa proporción no entra, prueba proporciones más
 * cercanas al cuadrado; en el último caso, el cuadrado más grande.
 * @param {{w: number, h: number}} cells — tamaño del patrón (0 × 0 sin especie)
 * @returns {{width: number, height: number}}
 */
export function worldFor({w, h}, R, {shift = 0, min = 64, max = 1024} = {}) {
    const need = Math.max(w, h, 2 * R + 1) * 2, side = Math.max(need, min);
    for (let s = shift; ; s -= Math.sign(s)) {
        for (let long = 4; long <= max; long *= 2) {
            const dims = worldDims(long, s);
            if (Math.min(dims.width, dims.height) >= side) return dims;
        }
        if (s === 0) return {width: max, height: max};
    }
}

/** "256 × 128", o "256²" si es cuadrado. */
export function formatWorld({width, height}) {
    return width === height ? `${width}²` : `${width} × ${height}`;
}
