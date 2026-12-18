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
    formatRuleString,
    ruleCountLimit,
    usesDigitNotation,
    RuleFormatError,
    getLexicographicSortKey,
    compareRulesLexicographically
};