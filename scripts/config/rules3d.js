/**
 * rules3d.js — Reglas de los autómatas 3D con decaimiento (notación de Softology).
 *
 * Formato `S/B/C/N`, p. ej. `4/4/5/M` o `9-26/5-7,12-13,15/16/M`:
 *   S — vecinos vivos con los que una celda viva sobrevive (números y rangos x-y).
 *   B — vecinos vivos con los que una celda muerta nace.
 *   C — estados totales contando muerta y viva (2..255), como la C de Generations
 *       de Golly: 0 muerta, 1 viva, 2..C-1 en decaimiento.
 *   N — vecindad: M (Moore, 26 vecinos) o VN (von Neumann, 6).
 *
 * Solo el estado 1 cuenta como vecino; una celda en decaimiento avanza un estado
 * por generación sin importar sus vecinos y no puede renacer. Es la semántica de
 * core/engines/generations-engine.js llevada a 3D.
 *
 * Módulo liviano (sin motor): lo importa la UI al arrancar para listar los
 * ejemplos y validar la regla; el motor se carga recién al activar el modo.
 */

export const Neighborhood3D = Object.freeze({
    MOORE: 'M',
    VON_NEUMANN: 'VN',
});

/** Vecinos de cada vecindad 3D. */
export const NEIGHBOR_COUNT_3D = Object.freeze({
    [Neighborhood3D.MOORE]: 26,
    [Neighborhood3D.VON_NEUMANN]: 6,
});

/**
 * Error de parseo con código y parámetros, para que la UI lo traduzca
 * (`t('ca3d.error.' + code, params)`).
 */
export class Rule3DError extends Error {
    constructor(code, params = {}) {
        super(`${code} ${JSON.stringify(params)}`);
        this.code = code;
        this.params = params;
    }
}

/**
 * @typedef {Object} Rule3D
 * @property {Uint8Array} survive — LUT por nº de vecinos vivos (0..26)
 * @property {Uint8Array} birth   — LUT por nº de vecinos vivos (0..26)
 * @property {number} states      — C
 * @property {'M'|'VN'} neighborhood
 * @property {string} text        — notación normalizada
 */

/** Lista de números y rangos (`0-6,9,13-26`) a LUT. La lista vacía es válida. */
function parseCounts(text, max, field) {
    const lut = new Uint8Array(27);
    const src = text.trim();
    if (src === '') return lut;
    for (const part of src.split(',')) {
        const m = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(part);
        if (!m) throw new Rule3DError('term', {field, term: part.trim()});
        const a = Number(m[1]);
        const b = m[2] === undefined ? a : Number(m[2]);
        if (b < a) throw new Rule3DError('descending', {field, term: `${a}-${b}`});
        if (b > max) throw new Rule3DError('range', {field, value: b, max});
        for (let i = a; i <= b; i++) lut[i] = 1;
    }
    return lut;
}

/** LUT a lista compacta de números y rangos. */
function formatCounts(lut, max) {
    const parts = [];
    for (let i = 0; i <= max; i++) {
        if (!lut[i]) continue;
        let j = i;
        while (j + 1 <= max && lut[j + 1]) j++;
        parts.push(j > i ? `${i}-${j}` : `${i}`);
        i = j;
    }
    return parts.join(',');
}

/**
 * @param {string} text
 * @returns {Rule3D}
 * @throws {Rule3DError}
 */
export function parseRule3D(text) {
    const parts = String(text).trim().split('/');
    if (parts.length !== 4) throw new Rule3DError('format');

    const neighborhood = parts[3].trim().toUpperCase();
    const max = NEIGHBOR_COUNT_3D[neighborhood];
    if (max === undefined) throw new Rule3DError('neighborhood');

    const states = Number(parts[2].trim());
    if (!Number.isInteger(states) || states < 2 || states > 255) throw new Rule3DError('states');

    const rule = {
        survive: parseCounts(parts[0], max, 'S'),
        birth: parseCounts(parts[1], max, 'B'),
        states,
        neighborhood,
        text: ''
    };
    rule.text = formatRule3D(rule);
    return rule;
}

/** @param {Rule3D} rule */
export function formatRule3D(rule) {
    const max = NEIGHBOR_COUNT_3D[rule.neighborhood];
    return `${formatCounts(rule.survive, max)}/${formatCounts(rule.birth, max)}/${rule.states}/${rule.neighborhood}`;
}

/**
 * Reglas de ejemplo con su siembra: una caja centrada de lado 2·radius celdas
 * (o `fraction` del lado del volumen) con densidad `density`.
 *
 * Fuentes: las reglas de Softology recopiladas por williamyang98/3D-Cellular-Automata,
 * con sus parámetros de siembra, y los ejemplos de TanTanDev/3d_celluar_automata. En
 * TanTan "states" no cuenta el estado muerto: acá figuran con C = states + 1, y su
 * siembra (12³ puntos al azar en una caja de 13³) equivale a radio 6, densidad 0,55.
 */
export const PRESETS_3D = Object.freeze([
    {name: '445', rule: '4/4/5/M', seed: {radius: 15, density: 0.1}},
    {name: 'Amoeba 1', rule: '9-26/5-7,12-13,15/16/M', seed: {radius: 8, density: 0.3}},
    {name: 'Amoeba 2', rule: '9-26/5-7,12-13,15/5/M', seed: {radius: 5, density: 0.3}},
    {name: 'Builder 1', rule: '6,9/4,6,8-9/10/M', seed: {radius: 7, density: 0.35}},
    {name: 'Builder (TanTan)', rule: '2,6,9/4,6,8-10/11/M', seed: {radius: 6, density: 0.55}},
    {name: 'Clouds 1', rule: '13-26/13-14,17-19/2/M', seed: {fraction: 1, density: 0.5}},
    {name: 'Crystal Growth 1', rule: '0-6/1,3/2/VN', seed: {radius: 1, density: 1}},
    {name: 'Crystal Growth 2', rule: '1-3/1-3/5/VN', seed: {radius: 1, density: 1}},
    {name: 'Expand Then Die', rule: '4/3/21/M', seed: {radius: 6, density: 0.55}},
    {name: 'Fancy Snancy', rule: '0-3,7-9,11,13,18,21-22,24,26/4,13,17,20-24,26/5/M', seed: {radius: 6, density: 0.55}},
    {name: 'Large Lines', rule: '5/4,6,9-11,16-24/36/M', seed: {radius: 6, density: 0.55}},
    {name: 'Pretty Crystals', rule: '5-8/6-7,9/11/M', seed: {radius: 6, density: 0.55}},
    {name: 'Pyroclastic', rule: '4-7/6-8/10/M', seed: {radius: 5, density: 0.2}},
    {name: 'Ripple Cube', rule: '8-26/4,12-13,15/10/M', seed: {radius: 10, density: 0.35}},
    {name: 'Slow Decay', rule: '8,11,13-26/13-26/5/M', seed: {fraction: 1, density: 0.45}},
    {name: 'Slowly Expanding Blob', rule: '9-26/5-7,12-13,15/21/M', seed: {radius: 6, density: 0.55}},
    {name: 'Spiky Growth', rule: '7-26/4,12-13,15/10/M', seed: {radius: 7, density: 0.32}},
    {name: 'Swapping Structures', rule: '3,6,9/4,8,10/21/M', seed: {radius: 6, density: 0.55}},
    {name: '678 678', rule: '6-8/6-8/3/M', seed: {radius: 5, density: 0.3}},
]);

/**
 * Radio de siembra en celdas para un volumen de lado `size` (los ejemplos con
 * `fraction` siembran una parte del volumen, no un radio fijo).
 * @param {{radius?: number, fraction?: number}} seed
 * @param {number} size
 */
export function seedRadiusFor(seed, size) {
    const r = seed.fraction !== undefined ? Math.round(seed.fraction * size / 2) : seed.radius;
    return Math.max(1, Math.min(Math.floor(size / 2), r));
}
