/**
 * scripts/config/rules.js
 *
 * Utilidades de parseo, formato y comparación de reglas B/S.
 * Sin dependencias externas — importable desde cualquier módulo.
 */

/**
 * Parsea una cadena canónica "B{digits}/S{digits}" en arrays de números.
 * @param   {string} ruleString — ej. "B3/S23"
 * @returns {{ survival: number[], birth: number[] }}
 */
function parseRuleString(ruleString) {
    // Normalizar a mayúsculas para aceptar "b3/s23" igual que "B3/S23"
    const parts = ruleString.toUpperCase().split('/');
    let birth = [];
    let survival = [];

    if (parts[0].startsWith('B')) {
        birth = parts[0].substring(1).split('').map(Number);
    }
    if (parts[1] && parts[1].startsWith('S')) {
        survival = parts[1].substring(1).split('').map(Number);
    }

    return {survival, birth};
}

/**
 * Mayor conteo que se escribe con un dígito por valor (notación "B3/S23"). Con
 * vecindades de más vecinos, los conteos son números separados y rangos ("34-45").
 */
const SINGLE_DIGIT_MAX = 9;

/**
 * Mayor conteo de vecinos que aceptan B y S con una vecindad de `neighborCount`
 * vecinos. Al menos 8: las reglas predefinidas (Moore radio 1) siguen siendo
 * válidas con vecindades más chicas, aunque esos conteos nunca se alcancen.
 * @param   {number} neighborCount
 * @returns {number}
 */
function ruleCountLimit(neighborCount) {
    return Math.max(neighborCount || 0, 8);
}

/**
 * true si con ese límite los conteos se escriben como dígitos sueltos ("23").
 * @param   {number} limit — de ruleCountLimit()
 * @returns {boolean}
 */
function usesDigitNotation(limit) {
    return limit <= SINGLE_DIGIT_MAX;
}

/**
 * Error de formato de regla. `key` y `params` son de i18n: la UI muestra
 * t(key, params) (este módulo no depende de la UI).
 */
class RuleFormatError extends Error {
    constructor(key, params = {}) {
        super(key);
        this.name = 'RuleFormatError';
        this.key = key;
        this.params = params;
    }
}

/**
 * Parsea una lista de conteos de vecinos (un campo B o S).
 *  - Límite ≤ 9: un dígito por conteo, sin separadores ("23" → [2, 3]).
 *  - Mayor: números y rangos separados por espacios o comas ("34-45 50"); como en
 *    la notación HROT de Golly. También acepta "34..45" (Larger than Life).
 * Ignora repetidos y devuelve los valores ordenados.
 * @param   {string} str
 * @param   {number} limit — de ruleCountLimit()
 * @returns {number[]}
 * @throws  {RuleFormatError}
 */
function parseNeighborCounts(str, limit) {
    const text = (str ?? '').trim();
    if (!text) return [];
    const values = new Set();

    if (usesDigitNotation(limit)) {
        if (!/^\d+$/.test(text)) throw new RuleFormatError('rule.error.digits', {max: limit});
        for (const ch of text) values.add(Number(ch));
    } else {
        for (const token of text.split(/[\s,]+/)) {
            if (!token) continue;
            const m = token.match(/^(\d+)(?:(?:-|\.\.)(\d+))?$/);
            if (!m) throw new RuleFormatError('rule.error.token', {token});
            const from = Number(m[1]);
            const to = m[2] !== undefined ? Number(m[2]) : from;
            if (from > to) throw new RuleFormatError('rule.error.range', {token});
            if (to > limit) throw new RuleFormatError('rule.error.max', {value: to, max: limit});
            for (let n = from; n <= to; n++) values.add(n);
        }
    }

    for (const n of values) {
        if (n > limit) throw new RuleFormatError('rule.error.max', {value: n, max: limit});
    }
    return [...values].sort((a, b) => a - b);
}

/**
 * Inverso de parseNeighborCounts(): dígitos juntos si el límite lo permite; si no,
 * números separados por `separator`, con 3 o más consecutivos como rango ("34-45").
 * @param   {number[]} values
 * @param   {number}   limit — de ruleCountLimit() (Infinity: siempre números separados)
 * @param   {string}   [separator=' ']
 * @returns {string}
 */
function formatNeighborCounts(values, limit, separator = ' ') {
    const sorted = [...new Set(values)].sort((a, b) => a - b);
    if (usesDigitNotation(limit) && sorted.every(n => n <= SINGLE_DIGIT_MAX)) return sorted.join('');

    const parts = [];
    for (let i = 0; i < sorted.length;) {
        let j = i;
        while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
        if (j - i >= 2) {
            parts.push(`${sorted[i]}-${sorted[j]}`);
        } else {
            for (let k = i; k <= j; k++) parts.push(String(sorted[k]));
        }
        i = j + 1;
    }
    return parts.join(separator);
}

/**
 * Notación de una regla B/S.
 *  - Sin `hrot` (Moore radio 1): "B3/S23". Si algún conteo supera 9, con listas
 *    separadas por comas ("B34-45/S34-58"), para que no sea ambigua.
 *  - Con `hrot`: notación HROT de Golly, "R5,C0,S34-58,B34-45,NM". Cuenta sin la
 *    célula central (outer totalistic), igual que RuleEngine.
 * @param   {number[]} birth
 * @param   {number[]} survival
 * @param   {{radius: number, code: string}|null} [hrot] — de NeighborhoodCalculator.toHrot()
 * @returns {string}
 */
function formatRuleString(birth, survival, hrot = null) {
    if (!hrot) {
        const limit = [...birth, ...survival].some(n => n > SINGLE_DIGIT_MAX) ? Infinity : SINGLE_DIGIT_MAX;
        return `B${formatNeighborCounts(birth, limit, ',')}/S${formatNeighborCounts(survival, limit, ',')}`;
    }
    const list = values => formatNeighborCounts(values, Infinity, ',');
    return `R${hrot.radius},C0,S${list(survival)},B${list(birth)},${hrot.code}`;
}

/**
 * Decodifica el "N@hex" de HROT: cuadrado (2R+1)² sin la célula central, fila por
 * fila desde arriba y de izquierda a derecha, primer bit el más significativo
 * (inverso de NeighborhoodCalculator.toHrot()).
 * @param   {string} hex
 * @param   {number} radius
 * @returns {{dx: number, dy: number}[]|null} null si el largo no corresponde al radio
 */
function decodeHrotNeighborhood(hex, radius) {
    if (!/^[0-9A-F]*$/i.test(hex) || hex.length !== radius * (radius + 1)) return null;
    const offsets = [];
    let bit = 0;
    for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nibble = parseInt(hex[bit >> 2], 16);
            if (nibble & (8 >> (bit & 3))) offsets.push({dx, dy});
            bit++;
        }
    }
    return offsets;
}

/**
 * Vecindades con forma de HROT que son un conjunto de vecinos (sin pesos ni
 * paridad por celda), como las calcula Golly (gollybase/ltlalgo.cpp) sobre el
 * grid cuadrado, con dy < 0 hacia arriba. Sin la célula central: las cuentas
 * de HROT no la incluyen. Hexagonal, Asterisco y Trípode se definen para un
 * grid hexagonal, pero Golly las calcula con estos offsets en el cuadrado: la
 * evolución es la misma, solo cambia cómo se ve.
 */
const HROT_SHAPES = Object.freeze({
    C: (dx, dy, r) => dx * dx + dy * dy <= r * r + r,                    // circular
    2: (dx, dy, r) => dx * dx + dy * dy <= r * r,                        // L2 / euclídea
    B: (dx, dy) => ((dx + dy) & 1) === 1,                                // tablero
    D: (dx, dy) => ((dx + dy) & 1) === 0,                                // tablero alineado
    '+': (dx, dy) => dx === 0 || dy === 0,                               // cruz
    X: (dx, dy) => Math.abs(dx) === Math.abs(dy),                        // aspa
    '*': (dx, dy) => dx === 0 || dy === 0 || Math.abs(dx) === Math.abs(dy), // estrella
    '#': (dx, dy) => Math.abs(dy) === 1 || (Math.abs(dx) === 1 && dy !== 0)
        || (Math.abs(dx) <= 1 && dy === 0),                              // numeral
    H: (dx, dy, r) => Math.abs(dx - dy) <= r,                            // hexagonal
    A: (dx, dy) => dy === 0 || dx === 0 || dx === dy,                    // asterisco
    3: (dx, dy) => (dx === 0 && dy < 0) || (dy === 0 && dx < 0) || (dx === dy && dy > 0) // trípode
});

/**
 * Offsets de una vecindad HROT con forma (letra de HROT_SHAPES) y radio r.
 * @param   {string} letter
 * @param   {number} radius
 * @returns {{dx: number, dy: number}[]}
 */
function hrotShapeOffsets(letter, radius) {
    const inShape = HROT_SHAPES[letter];
    const offsets = [];
    for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
            if ((dx !== 0 || dy !== 0) && inShape(dx, dy, radius)) offsets.push({dx, dy});
        }
    }
    return offsets;
}

/**
 * Vecindad de offsets como tipo del simulador: Moore o Von Neumann si coincide
 * con una (p. ej. NC radio 1 es Moore radio 1; N2 radio 1, Von Neumann), si no custom.
 * @param   {{dx: number, dy: number}[]} offsets
 * @param   {number} radius
 * @returns {{type: 'moore'|'neumann'|'custom', radius: number, offsets?: {dx: number, dy: number}[]}}
 */
function classifyOffsets(offsets, radius) {
    const r = offsets.reduce((m, {dx, dy}) => Math.max(m, Math.abs(dx), Math.abs(dy)), 0);
    const box = (2 * r + 1) ** 2 - 1;
    const isNeumann = offsets.every(({dx, dy}) => Math.abs(dx) + Math.abs(dy) <= r);
    if (r > 0 && offsets.length === box) return {type: 'moore', radius: r};
    if (r > 0 && isNeumann && offsets.length === 2 * r * (r + 1)) return {type: 'neumann', radius: r};
    return {type: 'custom', radius, offsets};
}

/**
 * Parsea la regla de un archivo de Golly (cabecera "rule =" de un RLE):
 *  - B/S: "B3/S23", "B3S23", "S23/B3", la forma vieja "23/3" (S/B) y el sufijo "V"
 *    (Von Neumann radio 1).
 *  - Generations: "B2/S/C3", "B2/S/3", "/2/3" (S/B/C).
 *  - HROT: "R5,C0,S33-57,B34-45,NM", con NN (Von Neumann), N@hex (custom) o una
 *    vecindad con forma (NC, N2, NB, ND, N+, NX, N*, N#, NH, NA, N3; ver HROT_SHAPES).
 *    No: NL (cambia con la paridad de la celda) ni NG/NW (pesos).
 *  - Larger than Life: "R5,C0,M1,S34..58,B34..45,NM". Con M1 la célula central
 *    cuenta: la supervivencia se pasa a conteo sin ella (resta 1).
 *  - "Life" (B3/S23).
 * Solo sintaxis: los límites del simulador (radio, estados) los valida quien aplica.
 * @param   {string} text
 * @returns {{birth: number[], survival: number[], states: number,
 *            neighborhood: {type: 'moore'|'neumann'|'custom', radius: number,
 *                           offsets?: {dx: number, dy: number}[]}}}
 * @throws  {RuleFormatError} 'rule.import.unsupported' si no es una de esas formas
 */
function parseGollyRule(text) {
    const rule = (text ?? '').trim().replace(/\s+/g, '');
    const unsupported = () => new RuleFormatError('rule.import.unsupported', {rule});
    const upper = rule.toUpperCase();
    const digits = str => [...new Set(str)].map(Number).sort((a, b) => a - b);

    if (upper === 'LIFE') {
        return {birth: [3], survival: [2, 3], states: 2, neighborhood: {type: 'moore', radius: 1}};
    }

    if (/^R\d+,/.test(upper)) {
        const fields = {};
        let key = null;
        for (const token of upper.split(',')) {
            const m = token.match(/^([A-Z])(.*)$/);
            if (m) {
                key = m[1];
                if (key in fields) throw unsupported();
                fields[key] = m[2] ? [m[2]] : [];
            } else if (key === 'S' || key === 'B') {
                fields[key].push(token);
            } else {
                throw unsupported();
            }
        }
        const unknown = Object.keys(fields).filter(k => !'RCMSBN'.includes(k));
        if (unknown.length || !fields.S || !fields.B) throw unsupported();
        const single = k => fields[k]?.length === 1 ? fields[k][0] : undefined;

        const radius = Number(single('R'));
        const c = fields.C ? Number(single('C')) : 0;
        const middle = fields.M ? Number(single('M')) : 0;
        if (!Number.isInteger(radius) || radius < 1 || !Number.isInteger(c) || ![0, 1].includes(middle)) {
            throw unsupported();
        }
        const counts = list => {
            try {
                return parseNeighborCounts(list.join(' '), Infinity);
            } catch {
                throw unsupported();
            }
        };
        let survival = counts(fields.S);
        const birth = counts(fields.B);
        if (middle === 1) survival = survival.filter(n => n > 0).map(n => n - 1);

        const code = fields.N ? single('N') : 'M';
        let neighborhood;
        if (code === 'M') {
            neighborhood = {type: 'moore', radius};
        } else if (code === 'N') {
            neighborhood = {type: 'neumann', radius};
        } else if (code?.startsWith('@')) {
            // Sufijo H: solo pide verla en grid hexagonal; el cálculo es el mismo
            const offsets = decodeHrotNeighborhood(code.slice(1).replace(/H$/, ''), radius);
            if (!offsets) throw unsupported();
            neighborhood = classifyOffsets(offsets, radius);
        } else if (code?.length === 1 && code in HROT_SHAPES) {
            neighborhood = classifyOffsets(hrotShapeOffsets(code, radius), radius);
        } else {
            throw unsupported();
        }
        return {birth, survival, states: Math.max(c, 2), neighborhood};
    }

    // B/S: partes separadas por "/", o "B3S23" sin barra
    const parts = upper.includes('/') ? upper.split('/') : upper.match(/^(B\d*)(S\d*V?)$/)?.slice(1);
    if (!parts || parts.length > 3) throw unsupported();
    let neighborhood = {type: 'moore', radius: 1};
    const last = parts.length - 1;
    if (parts[last].endsWith('V')) {
        neighborhood = {type: 'neumann', radius: 1};
        parts[last] = parts[last].slice(0, -1);
    }

    let birth = null, survival = null, states = 2;
    const bare = [];
    for (const part of parts) {
        const m = part.match(/^([BSCG]?)(\d*)$/);
        if (!m) throw unsupported();
        if (m[1] === 'B' && birth === null) birth = digits(m[2]);
        else if (m[1] === 'S' && survival === null) survival = digits(m[2]);
        else if ((m[1] === 'C' || m[1] === 'G') && m[2]) states = Number(m[2]);
        else if (!m[1]) bare.push(m[2]);
        else throw unsupported();
    }
    if (birth === null && survival === null) {
        // Forma vieja sin letras: S/B o S/B/C
        if (bare.length < 2) throw unsupported();
        [survival, birth] = [digits(bare[0]), digits(bare[1])];
        if (bare.length === 3) states = Number(bare[2]);
    } else {
        // "B2/S/3": un número suelto, después de B y S, es la cantidad de estados
        if (bare.length > 1 || (bare.length === 1 && (birth === null || survival === null))) throw unsupported();
        if (bare.length === 1) states = Number(bare[0]);
    }
    if (!Number.isInteger(states) || states < 2) throw unsupported();
    return {birth: birth ?? [], survival: survival ?? [], states, neighborhood};
}

/**
 * Parsea los campos B y S de la regla personalizada (formato según el límite, ver
 * parseNeighborCounts).
 * @param   {string} birthStr
 * @param   {string} survivalStr
 * @param   {number} [limit=8] — de ruleCountLimit(); define el formato de los campos
 * @returns {{ survival: number[], birth: number[] }}
 * @throws  {RuleFormatError} si los campos están vacíos o no son válidos
 */
function parseCustomRule(birthStr, survivalStr, limit = 8) {
    if (!birthStr?.trim() && !survivalStr?.trim()) {
        throw new RuleFormatError('rule.error.empty');
    }
    return {
        survival: parseNeighborCounts(survivalStr, limit),
        birth: parseNeighborCounts(birthStr, limit)
    };
}

/**
 * Genera una clave de ordenación lexicográfica para una regla.
 * @param   {number[]} birth
 * @param   {number[]} survival
 * @returns {string} — formato "B{key}|S{key}"
 */
function getLexicographicSortKey(birth, survival) {
    const bKey = (birth || []).slice().sort((a, b) => a - b).join('');
    const sKey = (survival || []).slice().sort((a, b) => a - b).join('');
    return `B${bKey}|S${sKey}`;
}

/**
 * Compara dos reglas lexicográficamente.
 * @param   {{ birth: number[], survival: number[] }} ruleA
 * @param   {{ birth: number[], survival: number[] }} ruleB
 * @returns {number} — negativo si A < B, 0 si iguales, positivo si A > B
 */
function compareRulesLexicographically(ruleA, ruleB) {
    const keyA = getLexicographicSortKey(ruleA.birth, ruleA.survival);
    const keyB = getLexicographicSortKey(ruleB.birth, ruleB.survival);
    return keyA.localeCompare(keyB);
}

export {
    parseRuleString,
    parseCustomRule,
    parseNeighborCounts,
    formatNeighborCounts,
    parseGollyRule,
    formatRuleString,
    ruleCountLimit,
    usesDigitNotation,
    RuleFormatError,
    getLexicographicSortKey,
    compareRulesLexicographically
};