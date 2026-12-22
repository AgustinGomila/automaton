/**
 * Paletas propias de los modos especiales cuyos colores tienen significado:
 * WireWorld (cabeza, cola, conductor), RD-2D (cantidad de fronteras abiertas,
 * 1–4), Langton (un color por estado de la regla, 1..N-1) y Lenia (256 tonos
 * para el estado continuo 0..1). No usan la paleta general de config/palettes.js;
 * en los tres primeros el estado 0 sigue siendo el fondo (color de Muerte de la
 * paleta general); en Lenia el fondo es el primer tono de su rampa.
 *
 * La elección de cada modo se guarda en localStorage por separado y la leen
 * los motores al activarse y en `applyPalette()`, que llama el selector del
 * panel del modo (SpecialModeController).
 */
import {decayColors} from './palettes.js';

/** Modos con paleta propia. */
export const PaletteMode = Object.freeze({
    WIREWORLD: 'wireworld',
    RD2D: 'rd2d',
    LANGTON: 'langton',
    LENIA: 'lenia',
});

/**
 * Paletas por modo, la primera es la de siempre (por defecto).
 * - WireWorld: {head, tail, conductor}.
 * - RD-2D: borders[i] = color con i+1 fronteras abiertas.
 * - Langton: `hue` = arcoíris (con 2 colores el estado 1 usa el color Vivo de la
 *   paleta general), o `stops` = rampa que se estira a los estados de la regla.
 * - Lenia: `stops` = rampa que se estira a 256 tonos (mapas de matplotlib).
 */
export const MODE_PALETTES = Object.freeze({
    [PaletteMode.WIREWORLD]: Object.freeze([
        {id: 'classic', head: '#60a5fa', tail: '#f97316', conductor: '#eab308'},
        {id: 'copper', head: '#fef3c7', tail: '#f87171', conductor: '#b45309'},
        {id: 'circuit', head: '#fde047', tail: '#fb923c', conductor: '#15803d'},
        {id: 'neon', head: '#f0abfc', tail: '#22d3ee', conductor: '#4338ca'},
        {id: 'mono', head: '#fafafa', tail: '#a3a3a3', conductor: '#525252'},
    ]),
    [PaletteMode.RD2D]: Object.freeze([
        {id: 'classic', borders: ['#ef4444', '#f97316', '#eab308', '#22c55e']},
        {id: 'ocean', borders: ['#1e40af', '#0284c7', '#22d3ee', '#a5f3fc']},
        {id: 'fire', borders: ['#7f1d1d', '#dc2626', '#f97316', '#fde047']},
        {id: 'viridis', borders: ['#46327e', '#277f8e', '#1fa187', '#fde725']},
        {id: 'mono', borders: ['#525252', '#8a8a8a', '#c4c4c4', '#fafafa']},
    ]),
    [PaletteMode.LANGTON]: Object.freeze([
        {id: 'rainbow', hue: true},
        {id: 'fire', stops: ['#b91c1c', '#f97316', '#facc15', '#fef9c3']},
        {id: 'ocean', stops: ['#1d4ed8', '#0ea5e9', '#22d3ee', '#a5f3fc']},
        {id: 'viridis', stops: ['#7b4fbf', '#3b8fb0', '#21a585', '#7ad151', '#fde725']},
        {id: 'mono', stops: ['#f5f5f5', '#6b6b6b']},
    ]),
    [PaletteMode.LENIA]: Object.freeze([
        {id: 'viridis', stops: ['#440154', '#3b528b', '#21918c', '#5ec962', '#fde725']},
        {id: 'inferno', stops: ['#000004', '#420a68', '#932667', '#dd513a', '#fca50a', '#fcffa4']},
        {id: 'jet', stops: ['#00007f', '#0000ff', '#00ffff', '#ffff00', '#ff0000', '#7f0000']},
        {id: 'ocean', stops: ['#020617', '#1e3a8a', '#0284c7', '#22d3ee', '#ecfeff']},
        {id: 'mono', stops: ['#000000', '#ffffff']},
    ]),
});

/** Clave de localStorage: {wireworld: id, rd2d: id, langton: id, lenia: id}. */
const STORAGE_KEY = 'automaton-mode-palettes';

const _chosen = _load();

function _load() {
    try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
        if (saved && typeof saved === 'object') return {...saved};
    } catch {
        // Sin acceso o JSON roto: paletas por defecto
    }
    return {};
}

/**
 * Paleta elegida para el modo (la primera si no hay elección guardada o si el
 * id guardado ya no existe).
 * @param {string} mode — PaletteMode.X
 */
export function getModePalette(mode) {
    const list = MODE_PALETTES[mode];
    return list.find(p => p.id === _chosen[mode]) ?? list[0];
}

/**
 * @param {string} mode — PaletteMode.X
 * @param {string} id   — id de MODE_PALETTES[mode]
 */
export function setModePalette(mode, id) {
    if (!MODE_PALETTES[mode]?.some(p => p.id === id)) return;
    _chosen[mode] = id;
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(_chosen));
    } catch {
        // Sin almacenamiento: vale solo para esta sesión
    }
}

/**
 * Colores de los estados 1..count de Langton con la paleta elegida.
 * Con el arcoíris y una regla de 2 colores devuelve [null]: el estado 1 toma
 * el color Vivo de la paleta general, como siempre.
 * @param {number} count — numColors − 1
 * @returns {(string|null)[]}
 */
export function langtonColors(count) {
    const p = getModePalette(PaletteMode.LANGTON);
    if (!p.hue) return decayColors(count, {decay: p.stops});
    if (count === 1) return [null];
    const hueStep = 360 / count;
    return Array.from({length: count}, (_, i) => `hsl(${(i * hueStep) | 0}, 80%, 55%)`);
}

/**
 * 256 tonos de Lenia con la paleta elegida: índice = estado cuantizado
 * (round(A·255)), el 0 es el fondo.
 * @returns {string[]}
 */
export function leniaColors() {
    return decayColors(256, {decay: getModePalette(PaletteMode.LENIA).stops});
}
