/**
 * grid-fit.js — Tamaño de grid que ocupa el espacio disponible del canvas.
 *
 * Fuente única del cálculo para el autoajuste inicial (grid-autofit.js), el botón
 * de autoajuste y los cambios de modo (GridController), y el grid propio de Hex
 * (SpecialModeController). Cada geometría ocupa distinto espacio por celda:
 *   - RECT: celdas cuadradas de lado cs.
 *   - TRIANGLE: cada celda rectangular son 2 triángulos de lado cs; el canvas mide
 *     (gw + 0.5)·cs de ancho y gh·(√3/2)·cs de alto (filas más bajas que cs).
 *   - HEX (pointy-top, odd-r): cols·cs·√3 + cs·√3/2 de ancho y rows·1.5·cs + 0.5·cs
 *     de alto.
 */

import {AppConfig} from '../utils/config.js';

/** Margen de seguridad para no tocar el borde del scroll (px). */
const MARGIN_PX = 6;
const SQRT3 = Math.sqrt(3);

const GridGeometry = Object.freeze({
    RECT: 'rect',
    TRIANGLE: 'triangle',
    HEX: 'hex'
});

/**
 * Mide el área real disponible para el canvas.
 *
 * Desktop: getBoundingClientRect de .canvas-wrapper.
 * Mobile: viewport − header − stats − barra de patrones − gaps.
 *
 * @returns {{w: number, h: number}|null} píxeles, o null si no se puede medir
 */
function measureCanvasArea() {
    if (window.innerWidth <= 768) return _measureMobile();

    const wrapper = document.querySelector('.canvas-wrapper');
    if (!wrapper) return null;

    const rect = wrapper.getBoundingClientRect();
    const w = Math.floor(rect.width - AppConfig.GRID.CANVAS_MARGIN - MARGIN_PX);
    const h = Math.floor(rect.height - AppConfig.GRID.CANVAS_MARGIN - MARGIN_PX);
    return (w > 0 && h > 0) ? {w, h} : null;
}

/** @private */
function _measureMobile() {
    const headerH = document.querySelector('header')?.getBoundingClientRect().height ?? 60;
    const statsH = document.querySelector('.stats')?.getBoundingClientRect().height ?? 40;
    const patternsH = document.querySelector('.patterns-horizontal-container')?.getBoundingClientRect().height ?? 120;
    const containerGaps = 40;

    const w = Math.floor(window.innerWidth - MARGIN_PX * 2);
    const h = Math.floor(window.innerHeight - headerH - statsH - patternsH - containerGaps);
    return (w > 0 && h > 0) ? {w, h} : null;
}

/**
 * Máximo grid que entra en `area` con el tamaño de celda dado.
 * @param {{w: number, h: number}} area - píxeles disponibles
 * @param {number} cellSize
 * @param {string} [geometry=GridGeometry.RECT]
 * @returns {{width: number, height: number}} celdas, dentro de [MIN_CELLS, MAX_CELLS]
 */
function fitGridSize(area, cellSize, geometry = GridGeometry.RECT) {
    const cs = Math.max(1, cellSize);
    let w, h;
    if (geometry === GridGeometry.TRIANGLE) {
        w = area.w / cs - 0.5;
        h = area.h / (cs * SQRT3 / 2);
    } else if (geometry === GridGeometry.HEX) {
        w = (area.w - cs * SQRT3 / 2) / (cs * SQRT3);
        h = (area.h - cs * 0.5) / (cs * 1.5);
    } else {
        w = area.w / cs;
        h = area.h / cs;
    }
    const clamp = (n) => Math.max(AppConfig.GRID.MIN_CELLS, Math.min(AppConfig.GRID.MAX_CELLS, Math.floor(n)));
    return {width: clamp(w), height: clamp(h)};
}

export {GridGeometry, measureCanvasArea, fitGridSize};
