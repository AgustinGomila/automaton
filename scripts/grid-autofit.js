/**
 * scripts/grid-autofit.js
 *
 * Detecta el tamaño óptimo de la cuadrícula al inicio de la app,
 * midiendo el espacio real disponible para el canvas una vez que
 * el layout se ha pintado. El cálculo vive en ui/grid-fit.js (compartido
 * con el botón de autoajuste y los cambios de modo).
 *
 * Cambios ESM:
 *   - eventBus importado; sin acceso a window.eventBus.
 *   - automaton recibido del payload de Events.APP_READY en lugar de window.app.automaton.
 */

import {eventBus, Events} from './infrastructure/event-bus.js';
import {fitGridSize, measureCanvasArea} from './ui/grid-fit.js';

/**
 * Aplica el tamaño al autómata y sincroniza todos los controles UI.
 * @param {CellularAutomaton} automaton
 * @param {number} gridWidth
 * @param {number} gridHeight
 */
function applyOptimalSize(automaton, gridWidth, gridHeight) {
    if (automaton.gridWidth === gridWidth && automaton.gridHeight === gridHeight) return;

    automaton.resizeGrid(gridWidth, gridHeight);

    _setEl('gridWidth', 'value', gridWidth);
    _setEl('gridHeight', 'value', gridHeight);
    _setEl('gridWidthValue', 'textContent', gridWidth);
    _setEl('gridHeightValue', 'textContent', gridHeight);

    const badge = document.getElementById('gridDimensionsBadge');
    if (badge) {
        badge.textContent = `${gridWidth}×${gridHeight}`;
        badge.classList.toggle('rect-badge', gridWidth !== gridHeight);
    }

    console.info(
        `🔲 Grid autofit: ${gridWidth}×${gridHeight} ` +
        `(cellSize=${automaton.cellSize}, ` +
        `${window.innerWidth <= 768 ? 'mobile' : 'desktop'}, ` +
        `viewport=${window.innerWidth}×${window.innerHeight})`
    );
}

function _setEl(id, prop, value) {
    const el = document.getElementById(id);
    if (el) el[prop] = value;
}

/**
 * Punto de entrada. La app emite Events.APP_READY con { automaton } en el payload.
 * Se usa doble rAF para garantizar que el navegador completó layout + paint.
 */
eventBus.on(Events.APP_READY, ({automaton}) => {
    requestAnimationFrame(() => requestAnimationFrame(() => {
        if (!automaton) return;
        const area = measureCanvasArea();
        if (!area) return;
        // Al inicio la app está en modo estándar: celdas cuadradas
        const {width, height} = fitGridSize(area, automaton.cellSize);
        applyOptimalSize(automaton, width, height);
    }));
});