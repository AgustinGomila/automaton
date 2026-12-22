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
 * Las celdas piramidales (Cell3D.PYRAMID) usan otra notación, `B135/S02`: tienen solo 5
 * vecinas y no llevan decaimiento. Los dodecaedros rómbicos (Cell3D.RHOMBIC) usan S/B/C,
 * sin la vecindad: siempre son 12 vecinas.
 *
 * Módulo liviano (sin motor): lo importa la UI al arrancar para listar los
 * ejemplos y validar la regla; el motor se carga recién al activar el modo.
 */

/**
 * Tipos de celda del modo 3D: el cubo entero, el cubo dividido en 6 pirámides, o el
 * dodecaedro rómbico (12 caras).
 */
export const Cell3D = Object.freeze({
    CUBE: 'cube',
    PYRAMID: 'pyramid',
    RHOMBIC: 'rhombic',
});

/** Qué se siembra con dodecaedros rómbicos: células al azar, una nave o una flota. */
export const Seed3D = Object.freeze({
    RANDOM: 'random',
    SHIP: 'ship',
    FLEET: 'fleet',
});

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
 * @typedef {Object} PyramidRule
 * @property {Uint8Array} birth   — LUT por nº de vecinas vivas (0..5)
 * @property {Uint8Array} survive — LUT por nº de vecinas vivas (0..5)
 * @property {2} states
 * @property {string} text        — notación normalizada
 */

/**
 * Regla de pirámides: `B135/S02` (también con rangos y comas, `B1,3/S0-2`) o su número
 * de 0 a 4095, donde el bit 6·viva + vecinas da el estado siguiente.
 * @param {string} text
 * @returns {PyramidRule}
 * @throws {Rule3DError}
 */
export function parsePyramidRule(text) {
    const src = String(text).trim();
    const birth = new Uint8Array(6);
    const survive = new Uint8Array(6);
    if (/^\d+$/.test(src)) {
        const number = Number(src);
        if (number > 4095) throw new Rule3DError('pyramidFormat');
        for (let v = 0; v < 6; v++) {
            birth[v] = number >> v & 1;
            survive[v] = number >> (6 + v) & 1;
        }
    } else {
        const m = /^B([\d,\-\s]*)\/\s*S([\d,\-\s]*)$/i.exec(src);
        if (!m) throw new Rule3DError('pyramidFormat');
        parsePyramidCounts(m[1], birth, 'B');
        parsePyramidCounts(m[2], survive, 'S');
    }
    const digits = (lut) => [0, 1, 2, 3, 4, 5].filter(v => lut[v]).join('');
    return {birth, survive, states: 2, text: `B${digits(birth)}/S${digits(survive)}`};
}

/** Dígitos sueltos o rangos (`135`, `1,3`, `0-2`) a LUT. */
function parsePyramidCounts(text, lut, field) {
    const src = text.replace(/[\s,]/g, '');
    if (!/^(\d(-\d)?)*$/.test(src)) throw new Rule3DError('pyramidFormat');
    for (const [term, from, to = from] of src.matchAll(/(\d)(?:-(\d))?/g)) {
        if (to < from) throw new Rule3DError('descending', {field, term});
        if (to > 5) throw new Rule3DError('range', {field, value: Number(to), max: 5});
        for (let v = Number(from); v <= Number(to); v++) lut[v] = 1;
    }
}

/**
 * Ejemplos de pirámides, elegidos de un barrido de las 2048 reglas sin B0. `id` es la
 * clave i18n del nombre (`ca3d.pyramid.<id>`). Con B1 crecen desde cualquier semilla;
 * sin B1 (los bloques) nada sale de los cubos sembrados, porque una pirámide de un cubo
 * vacío toca una sola vecina de afuera.
 */
export const PRESETS_PYRAMID = Object.freeze([
    {id: 'splittingFlake', rule: 'B135/S02', seed: {radius: 1, density: 1}},
    {id: 'solidFlake', rule: 'B1/S1234', seed: {radius: 1, density: 1}},
    {id: 'hollowFlake', rule: 'B1/S3', seed: {radius: 1, density: 1}},
    {id: 'cavityFlake', rule: 'B15/S0345', seed: {radius: 1, density: 1}},
    {id: 'facetedCrystal', rule: 'B12/S0', seed: {radius: 1, density: 1}},
    {id: 'solidCrystal', rule: 'B123/S12345', seed: {radius: 1, density: 1}},
    {id: 'roughCrystal', rule: 'B14/S4', seed: {radius: 1, density: 1}},
    {id: 'dentedCrystal', rule: 'B1235/S05', seed: {radius: 1, density: 1}},
    {id: 'flickerBlock', rule: 'B235/S015', seed: {fraction: 0.5, density: 0.3}},
    {id: 'oscillatorBlock', rule: 'B23/S034', seed: {fraction: 0.5, density: 0.3}},
    {id: 'reliefBlock', rule: 'B24/S0345', seed: {fraction: 0.5, density: 0.3}},
    {id: 'sparseBlock', rule: 'B345/S014', seed: {fraction: 0.5, density: 0.35}},
]);

/**
 * Regla de dodecaedros rómbicos: S/B/C con 0 a 12 vecinas, p. ej. `3/3/2`. No admite B0:
 * el motor guarda la red en un volumen con la mitad de los puntos sin usar, y nacerían.
 * @param {string} text
 * @returns {Rule3D} sin `neighborhood`
 * @throws {Rule3DError}
 */
export function parseRhombicRule(text) {
    const parts = String(text).trim().split('/');
    if (parts.length !== 3) throw new Rule3DError('rhombicFormat');
    const states = Number(parts[2].trim());
    if (!Number.isInteger(states) || states < 2 || states > 255) throw new Rule3DError('states');
    const survive = parseCounts(parts[0], 12, 'S');
    const birth = parseCounts(parts[1], 12, 'B');
    if (birth[0]) throw new Rule3DError('birthZero');
    return {survive, birth, states, text: `${formatCounts(survive, 12)}/${formatCounts(birth, 12)}/${states}`};
}

/** Nave de "Life 3333", la regla de Carter Bays para esta red: 7 celdas, período 2. */
const SHIP_3333 = [[2, 0, 0, 1], [1, 1, 2, 1], [3, 1, 2, 1], [2, 2, 2, 1], [2, 1, 3, 1], [1, 2, 3, 1], [3, 2, 3, 1]];

const SHIP_TRAIL = [
    [3, 1, 0, 1], [2, 2, 0, 1], [3, 3, 0, 3], [3, 0, 1, 1], [2, 1, 1, 1], [4, 1, 1, 2], [1, 2, 1, 1],
    [3, 2, 1, 3], [2, 3, 1, 2], [3, 1, 2, 2], [2, 2, 2, 1], [4, 2, 2, 3],
];

/**
 * Ejemplos de dodecaedros rómbicos. `id` es la clave i18n (`ca3d.rhombic.<id>`), `ship` las
 * celdas [x, y, z, estado] de una nave (halladas con sopas al azar).
 */
export const PRESETS_RHOMBIC = Object.freeze([
    {id: 'colony', rule: '2,3/3/5', seed: {radius: 7, density: 0.25}},
    {id: 'shipSoup', rule: '3,4/3/4', seed: {radius: 14, density: 0.25}},
    {id: 'life3333', rule: '3/3/2', seed: {kind: Seed3D.SHIP}, ship: SHIP_3333},
    {id: 'life3333Fleet', rule: '3/3/2', seed: {kind: Seed3D.FLEET}, ship: SHIP_3333},
    {
        id: 'fiveCellShip', rule: '1,5,6/3,4,5/2', seed: {kind: Seed3D.SHIP},
        ship: [[2, 0, 0, 1], [1, 1, 0, 1], [3, 1, 0, 1], [4, 2, 0, 1], [3, 3, 0, 1]],
    },
    {
        id: 'straightShip', rule: '0,5/3,4,6/2', seed: {kind: Seed3D.SHIP},
        ship: [
            [0, 0, 0, 1], [1, 1, 0, 1], [0, 2, 0, 1], [2, 2, 0, 1], [0, 0, 2, 1], [2, 0, 2, 1], [0, 2, 2, 1],
            [2, 2, 2, 1],
        ],
    },
    {id: 'trailShip', rule: '3/3,4,6/4', seed: {kind: Seed3D.SHIP}, ship: SHIP_TRAIL},
    {id: 'trailFleet', rule: '3/3,4,6/4', seed: {kind: Seed3D.FLEET}, ship: SHIP_TRAIL},
    {
        id: 'longShip', rule: '2,4,6/3,4,6/4', seed: {kind: Seed3D.SHIP},
        ship: [
            [3, 1, 0, 3], [2, 2, 0, 3], [3, 0, 1, 1], [2, 1, 1, 2], [4, 1, 1, 2], [1, 2, 1, 1], [3, 2, 1, 2],
            [5, 2, 1, 3], [2, 3, 1, 2], [3, 4, 1, 3], [4, 0, 2, 1], [3, 1, 2, 1], [5, 1, 2, 2], [2, 2, 2, 1],
            [4, 2, 2, 3], [1, 3, 2, 1], [3, 3, 2, 3], [5, 3, 2, 3], [2, 4, 2, 2], [4, 4, 2, 3], [3, 2, 3, 1],
            [4, 3, 3, 2],
        ],
    },
    {id: 'foam', rule: '3,4/2/10', seed: {radius: 6, density: 0.25}},
    {id: 'solidFlake', rule: '0-12/1/2', seed: {radius: 1, density: 1}},
    {id: 'triangleCrystal', rule: '/1,2/2', seed: {radius: 1, density: 1}},
    {id: 'beatingFlake', rule: '/1/5', seed: {radius: 1, density: 1}},
    {id: 'coreFlake', rule: '1,2/1,3/10', seed: {radius: 1, density: 1}},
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
