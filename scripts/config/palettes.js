/**
 * palettes.js — Paletas de colores por estado, compartidas por todos los modos.
 *
 * Una paleta fija los cuatro colores del panel "Efectos" y la rampa de
 * decaimiento de los modos multiestado:
 *   dead  — celda muerta (fondo)
 *   born  — nacida en esta generación (efecto de actividad)
 *   alive — viva
 *   dying — murió en esta generación (efecto de actividad)
 *   decay — paradas de la rampa de los estados de decaimiento 2..C-1 de
 *           Generations (2D) y del modo 3D, del más reciente al más viejo. Se
 *           interpolan en RGB para cualquier cantidad de estados.
 *
 * La paleta activa es estado de la app: la elige EffectsController (selector o
 * swatches) y la leen Generations y el renderer 3D al armar sus colores, así los
 * modos que se activan después la respetan. Los modos con colores de significado
 * propio (RD-2D, Langton, WireWorld) no la usan.
 *
 * Se guarda en localStorage con cada cambio (la predefinida por id, la
 * personalizada con sus colores) y se restaura al cargar el módulo.
 */

import {AppConfig} from '../utils/config.js';

/** Paletas predefinidas. `id` también es la clave i18n del nombre (`palette.<id>`). */
export const PALETTES = Object.freeze([
    {
        // La de siempre: los colores por defecto de AppConfig, y la rampa
        // amarillo → rojo oscuro que Generations usaba (hsl 60°→0°, 50%→10%)
        id: 'classic',
        dead: AppConfig.RENDER.COLOR_DEAD,
        born: AppConfig.RENDER.COLOR_BORN,
        alive: AppConfig.RENDER.COLOR_ALIVE,
        dying: AppConfig.RENDER.COLOR_DYING,
        decay: ['#f2f20d', '#c29409', '#924d08', '#611c05', '#300303'],
    },
    {
        id: 'ocean',
        dead: '#0b1324',
        born: '#a5f3fc',
        alive: '#0ea5e9',
        dying: '#6366f1',
        decay: ['#38bdf8', '#2563eb', '#4338ca', '#1e1b4b'],
    },
    {
        id: 'fire',
        dead: '#140b07',
        born: '#fef08a',
        alive: '#f97316',
        dying: '#dc2626',
        decay: ['#fbbf24', '#ea580c', '#b91c1c', '#450a0a'],
    },
    {
        id: 'forest',
        dead: '#0c1410',
        born: '#d9f99d',
        alive: '#16a34a',
        dying: '#b45309',
        decay: ['#a3e635', '#65a30d', '#3f6212', '#1a2e05'],
    },
    {
        id: 'neon',
        dead: '#09090b',
        born: '#f5d0fe',
        alive: '#22d3ee',
        dying: '#f43f5e',
        decay: ['#e879f9', '#a855f7', '#6d28d9', '#2e1065'],
    },
    {
        // Rampa perceptualmente uniforme, legible con daltonismo
        id: 'viridis',
        dead: '#0f0f1e',
        born: '#fde725',
        alive: '#5ec962',
        dying: '#3b528b',
        decay: ['#21918c', '#3b528b', '#472d7b', '#440154'],
    },
    {
        id: 'mono',
        dead: '#0a0a0a',
        born: '#ffffff',
        alive: '#d4d4d4',
        dying: '#737373',
        decay: ['#a3a3a3', '#525252', '#262626'],
    },
]);

/** Id de la paleta editada a mano (no coincide con ninguna predefinida). */
export const CUSTOM_PALETTE_ID = 'custom';

/** Claves de los cuatro colores del panel, en el orden de los swatches. */
export const PALETTE_KEYS = Object.freeze(['dead', 'born', 'alive', 'dying']);

/** Clave de localStorage de la paleta elegida. */
const STORAGE_KEY = 'automaton-palette';

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

let _active = _load();

function _copy(p) {
    return {...p, decay: [...p.decay]};
}

/**
 * Paleta guardada, o la Clásica si no hay, no se puede leer (modo privado,
 * almacenamiento bloqueado) o no es válida. Una predefinida se restaura desde
 * PALETTES por id: si se retocan sus colores en el código, se ve la versión nueva.
 */
function _load() {
    try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
        const preset = PALETTES.find(p => p.id === saved?.id);
        if (preset) return _copy(preset);
        if (saved?.id === CUSTOM_PALETTE_ID && _isValidCustom(saved)) {
            return {
                id: CUSTOM_PALETTE_ID, ...Object.fromEntries(PALETTE_KEYS.map(k => [k, saved[k]])),
                decay: [...saved.decay]
            };
        }
    } catch {
        // Sin acceso o JSON roto: paleta por defecto
    }
    return _copy(PALETTES[0]);
}

function _isValidCustom(p) {
    return PALETTE_KEYS.every(k => HEX_COLOR.test(p[k])) &&
        Array.isArray(p.decay) && p.decay.length > 0 && p.decay.every(c => HEX_COLOR.test(c));
}

function _save() {
    try {
        const data = _active.id === CUSTOM_PALETTE_ID ? _active : {id: _active.id};
        localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
        // Sin almacenamiento: la paleta vale solo para esta sesión
    }
}

/** Paleta activa (no mutar: usar setActivePalette / setActiveColor). */
export function getActivePalette() {
    return _active;
}

/** @param {string} id — id de una paleta de PALETTES */
export function setActivePalette(id) {
    const p = PALETTES.find(q => q.id === id);
    if (p) {
        _active = _copy(p);
        _save();
    }
    return _active;
}

/**
 * Cambia uno de los cuatro colores (swatch editado a mano): la paleta pasa a
 * personalizada y conserva su rampa de decaimiento.
 * @param {'dead'|'born'|'alive'|'dying'} key
 * @param {string} color
 */
export function setActiveColor(key, color) {
    _active = {..._active, decay: [..._active.decay], id: CUSTOM_PALETTE_ID, [key]: color};
    _save();
}

/** Marca la paleta como personalizada (p. ej. un swatch de Generations editado). */
export function markActivePaletteCustom() {
    _active = {..._active, decay: [..._active.decay], id: CUSTOM_PALETTE_ID};
    _save();
}

/**
 * Colores de `count` estados de decaimiento, del más reciente al más viejo,
 * interpolados entre las paradas de la paleta.
 * @param {number} count
 * @param {{decay: string[]}} [palette]
 * @returns {string[]} colores #rrggbb
 */
export function decayColors(count, palette = _active) {
    const stops = palette.decay.map(_hexToRgb);
    if (stops.length === 1) return new Array(count).fill(palette.decay[0]);
    const out = [];
    for (let i = 0; i < count; i++) {
        const t = count === 1 ? 0 : i / (count - 1);
        const f = t * (stops.length - 1);
        const k = Math.min(stops.length - 2, Math.floor(f));
        const u = f - k;
        const a = stops[k], b = stops[k + 1] ?? stops[k];
        out.push(_rgbToHex(a.map((c, j) => c + (b[j] - c) * u)));
    }
    return out;
}

function _hexToRgb(hex) {
    const v = parseInt(hex.slice(1), 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

function _rgbToHex(rgb) {
    return '#' + rgb.map(c => Math.round(c).toString(16).padStart(2, '0')).join('');
}
