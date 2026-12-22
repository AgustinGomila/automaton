/**
 * random-rules.js — Reglas al azar para el botón "Aleatoria" de cada modo con regla
 * editable (Life-like/HROT, Hexagonal, Lenia, 3D, Langton, Wolfram, Triangular).
 *
 * No es un muestreo uniforme: una regla uniforme casi siempre muere o llena el grid
 * en pocas generaciones. Cada generador acota el espacio a la zona donde están las
 * reglas conocidas del modo (nacimiento con pocos conteos y sin B0/B1, que explotan;
 * en vecindades grandes, rangos contiguos como las HROT de Golly; en Lenia, σ
 * proporcional a μ como en las especies). Sale variedad, no garantía de vida.
 *
 * Todas reciben `rand` (por defecto Math.random) para poder repetirse con semilla.
 */

/** Entero en [a, b]. */
function int(a, b, rand) {
    return a + Math.floor(rand() * (b - a + 1));
}

/** `k` valores distintos de [a, b], ordenados. */
function pick(k, a, b, rand) {
    const pool = [];
    for (let v = a; v <= b; v++) pool.push(v);
    for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    return pool.slice(0, Math.min(k, pool.length)).sort((x, y) => x - y);
}

/** Rango contiguo [lo·max, hi·max] con ancho entre wMin·max y wMax·max (fracciones). */
function range(max, lo, hi, wMin, wMax, rand) {
    const start = Math.round(max * (lo + rand() * (hi - lo)));
    const width = Math.max(1, Math.round(max * (wMin + rand() * (wMax - wMin))));
    const out = [];
    for (let v = Math.max(0, start); v <= Math.min(max, start + width); v++) out.push(v);
    return out;
}

/**
 * B/S para una vecindad de `max` vecinos. Hasta 8 (Moore r1, Neumann, personalizadas
 * chicas): conteos sueltos, nacimiento desde 2. Más grandes: un rango para cada uno.
 * @param {number} max — mayor conteo posible
 * @returns {{birth: number[], survival: number[]}}
 */
export function randomLifeLikeRule(max, rand = Math.random) {
    if (max <= 8) {
        return {
            birth: pick(int(1, 3, rand), Math.min(2, max), max, rand),
            survival: pick(int(1, 4, rand), 0, max, rand)
        };
    }
    return {
        birth: range(max, 0.12, 0.32, 0.03, 0.15, rand),
        survival: range(max, 0.08, 0.35, 0.08, 0.35, rand)
    };
}

/** B/S hexagonal (6 vecinos), como texto de dígitos para los campos del panel. */
export function randomHexRule(rand = Math.random) {
    const {birth, survival} = randomLifeLikeRule(6, rand);
    return {birth: birth.join(''), survival: survival.join('')};
}

/** Alturas de anillos de las especies (b), de uno a tres anillos. */
const LENIA_PEAKS = ['1', '1', '1', '1/2,1', '1,1/2', '1/3,1', '1,2/3,1/3', '1,1,1/2', '1/2,1,2/3'];

/**
 * Regla Lenia con el radio y el paso de tiempo actuales (cambiarlos cambia la escala,
 * no el comportamiento): anillos, μ en [0,1; 0,4] y σ = μ·[0,07; 0,17], la relación
 * de las especies del catálogo (Orbium: 0,15 y 0,015).
 * @param {{R: number, T: number}} current
 * @returns {string} regla en una línea (formato de formatLeniaRule)
 */
export function randomLeniaRule({R, T}, rand = Math.random) {
    const m = 0.1 + rand() * 0.3;
    const s = m * (0.07 + rand() * 0.1);
    const b = LENIA_PEAKS[int(0, LENIA_PEAKS.length - 1, rand)];
    return `R=${R};T=${T};b=${b};m=${m.toFixed(3)};s=${s.toFixed(4)};kn=1;gn=1`;
}

/** Lista de conteos a texto de rangos 3D: [4,5,6,9] → "4-6,9". */
function countsText(values) {
    const parts = [];
    for (let i = 0; i < values.length; i++) {
        let j = i;
        while (j + 1 < values.length && values[j + 1] === values[j] + 1) j++;
        parts.push(i === j ? `${values[i]}` : `${values[i]}-${values[j]}`);
        i = j;
    }
    return parts.join(',');
}

/**
 * Regla 3D S/B/C/N: Moore (26) casi siempre, a veces von Neumann (6); C de 2 a 20
 * (el decaimiento da las formas de los ejemplos de Softology).
 * @returns {string}
 */
export function randomRule3D(rand = Math.random) {
    const vn = rand() < 0.2;
    const max = vn ? 6 : 26;
    const survival = vn ? pick(int(1, 3, rand), 0, max, rand) : range(max, 0.1, 0.5, 0.05, 0.6, rand);
    const birth = vn ? pick(int(1, 2, rand), 1, 3, rand) : pick(int(1, 3, rand), 3, 10, rand);
    return `${countsText(survival)}/${countsText(birth)}/${int(2, 20, rand)}/${vn ? 'VN' : 'M'}`;
}

/**
 * Regla de pirámides (5 vecinas), nunca con B0. Con B1 crece desde cualquier semilla; sin
 * B1 se queda en los cubos sembrados, así que solo se ofrece si la siembra es grande.
 * @param {boolean} largeSeed
 * @returns {string} p. ej. "B135/S02"
 */
export function randomPyramidRule(largeSeed, rand = Math.random) {
    const grows = !largeSeed || rand() < 0.5;
    const birth = grows ? [1, ...pick(int(0, 2, rand), 2, 5, rand)] : pick(int(2, 3, rand), 2, 5, rand);
    return `B${birth.join('')}/S${pick(int(1, 4, rand), 0, 5, rand).join('')}`;
}

/**
 * Regla S/B/C de dodecaedros rómbicos (12 vecinas). Con una semilla chica nace con 1, que
 * da cristales desde una sola celda; con una grande nace con 3, donde aparecen las naves,
 * y casi siempre con decaimiento.
 * @param {boolean} largeSeed
 * @returns {string}
 */
export function randomRhombicRule(largeSeed, rand = Math.random) {
    const birth = largeSeed ? [3, ...pick(int(0, 2, rand), 4, 6, rand)] : [1, ...pick(int(0, 2, rand), 2, 6, rand)];
    const survival = pick(int(1, 4, rand), 0, 6, rand);
    return `${countsText(survival)}/${countsText(birth)}/${int(2, 6, rand)}`;
}

/** Regla de Langton de 2 a 8 letras con al menos una L y una R (si no, la hormiga no gira). */
export function randomLangtonRule(rand = Math.random) {
    const letters = rand() < 0.2 ? 'LRNU' : 'LR';
    for (; ;) {
        let rule = '';
        const n = int(2, 8, rand);
        for (let i = 0; i < n; i++) rule += letters[int(0, letters.length - 1, rand)];
        if (rule.includes('L') && rule.includes('R')) return rule;
    }
}

/** Regla elemental (Wolfram o triangular) de 1 a 254: 0 y 255 vacían o llenan todo. */
export function randomElementaryRule(rand = Math.random) {
    return int(1, 254, rand);
}
