import {AppConfig} from '../utils/config.js';
import {eventBus, Events} from '../infrastructure/event-bus.js';
import {SpecialEngineManager} from '../core/engines/special-engine-manager.js';
import {fitGridSize, GridGeometry, measureCanvasArea} from './grid-fit.js';

/**
 * GridController — Controlador de tamaño de grid y zoom.
 *
 * Responsabilidades:
 *   - Sliders de gridWidth, gridHeight y cellSize
 *   - Autofit del grid al espacio disponible del canvas, y reajuste al cambiar de
 *     modo mientras el tamaño siga a la pantalla (refitToScreen)
 *   - Aspect lock y presets de dimensiones
 *   - Toggle de grilla visual y highlights
 *   - Display y sincronización de badges de dimensiones
 *
 * Extraído de UIController para aislar la lógica de dimensionado del grid
 * del resto de responsabilidades de la UI.
 *
 * Dependencias externas (inyectadas en el constructor):
 *   - automaton            — instancia de CellularAutomaton
 *   - onStopAutomaton      — callback para detener la simulación
 *   - onSyncPlayButton     — callback para actualizar el botón play/pause
 *   - onShowNotification   — callback para mostrar notificaciones
 *   - addEventListener     — helper compartido para registro+cleanup de listeners
 */
class GridController {

    /**
     * @param {Object}   options
     * @param {Object}   options.automaton
     * @param {Function} options.onStopAutomaton    — detiene la simulación en curso
     * @param {Function} options.onSyncPlayButton   — sincroniza el estado visual del botón play
     * @param {Function} options.onShowNotification — (msg, type, duration) muestra toast
     * @param {Function} options.addEventListener   — (target, event, handler) registra+cleanup
     */
    constructor({automaton, onStopAutomaton, onSyncPlayButton, onShowNotification, addEventListener}) {
        this.automaton = automaton;

        // Callbacks hacia UIController para operaciones que cruzan dominios
        this._stopAutomaton = onStopAutomaton;
        this._syncPlayButton = onSyncPlayButton;
        this._showNotification = onShowNotification;
        this._addEventListener = addEventListener;

        // Estado del debounce compartido para sliders de grid
        this._gridSizeDebounceTimer = null;
        this._gridSizePendingValue = null;
        this._gridSizePendingHeight = undefined;  // undefined = cuadrado; number = rect
        this._rectAspectRatio = 1;          // ratio w/h cuando el candado está activo

        // true mientras el tamaño del grid venga del autoajuste (inicial o botón): al
        // cambiar de modo se reajusta a la geometría nueva (las filas triangulares
        // miden √3/2 de una cuadrada). Un tamaño elegido a mano lo apaga.
        this._followScreen = true;

        // Referencia al thumbnail random (si PatternManager lo necesita)
        // No corresponde a este controlador — está en patterns.js
    }

    // =========================================
    // LIFECYCLE
    // =========================================

    /**
     * Enlaza todos los listeners del dominio de grid.
     * Llamado desde UIController._bindEvents().
     */
    bindEvents() {
        this._addEventListener(document.getElementById('cellSize'), 'input', () => this.updateCellSize());
        this._addEventListener(document.getElementById('autoSizeBtn'), 'click', () => this.autoSizeGrid());
        this._addEventListener(document.getElementById('gridToggle'), 'click', () => this.toggleGrid());
        this._addEventListener(document.getElementById('gridHighlightsToggle'), 'click', () => this.toggleHighlightsGrid());
        this._bindGridRectEvents();
    }

    /**
     * Sincronización inicial de displays.
     * Llamado desde UIController._init() tras cargar reglas.
     */
    initDisplays() {
        this.updateGridSizeDisplay();
        this.updateCellSizeDisplay();
    }

    /**
     * Inicializa la UI rectangular: sliders, aspect lock, presets.
     * Llamado desde UIController._init() en app:ready.
     */
    initGridRectUI() {
        this._syncSlidersToAutomaton();
        this._setupAspectLockFeedback();
        this._bindPresetButtons();

        // eventBus.on() — no es un elemento DOM, no pasa por _addEventListener
        eventBus.on(Events.AUTOMATON_RESIZED, ({width, height}) => {
            const wSlider = document.getElementById('gridWidth');
            const hSlider = document.getElementById('gridHeight');
            const wDisplay = document.getElementById('gridWidthValue');
            const hDisplay = document.getElementById('gridHeightValue');
            if (wSlider) wSlider.value = width;
            if (hSlider) hSlider.value = height;
            if (wDisplay) wDisplay.textContent = width;
            if (hDisplay) hDisplay.textContent = height;
            this._updateAspectRatioBadge(width, height);
        });
    }

    destroy() {
        if (this._gridSizeDebounceTimer) clearTimeout(this._gridSizeDebounceTimer);
        this._gridSizeDebounceTimer = null;
    }

    // =========================================
    // GRID SIZE DISPLAY
    // =========================================

    updateGridSizeDisplay() {
        this._updateRectDisplays();
    }

    // =========================================
    // CELL SIZE — ZOOM
    // =========================================

    updateCellSize() {
        const slider = document.getElementById('cellSize');
        const value = parseInt(slider.value);
        const display = document.getElementById('cellSizeValue');
        if (display) display.textContent = `${value}px`;
        this.automaton.setCellSize(value);
    }

    /**
     * Aplica un zoom programático (p. ej. Alt+rueda) sincronizando el slider.
     * @param {number} size — px por celda; se acota a [MIN_CELL_SIZE, MAX_CELL_SIZE]
     * @returns {boolean} true si el zoom cambió
     */
    setCellSize(size) {
        const value = Math.min(Math.max(size, AppConfig.GRID.MIN_CELL_SIZE), AppConfig.GRID.MAX_CELL_SIZE);
        if (value === this.automaton.cellSize) return false;
        const slider = document.getElementById('cellSize');
        if (slider) slider.value = value;
        const display = document.getElementById('cellSizeValue');
        if (display) display.textContent = `${value}px`;
        this.automaton.setCellSize(value);
        return true;
    }

    updateCellSizeDisplay() {
        const slider = document.getElementById('cellSize');
        const display = document.getElementById('cellSizeValue');
        if (slider && display) display.textContent = `${parseInt(slider.value)}px`;
    }

    // =========================================
    // AUTOFIT
    // =========================================

    /**
     * Botón de autoajuste: el máximo grid que cabe en el espacio disponible del
     * canvas con el cellSize actual, según la geometría del modo. El tamaño vuelve
     * a seguir a la pantalla en los cambios de modo.
     */
    autoSizeGrid() {
        this._followScreen = true;
        const size = this._fitToScreen();
        if (size) this._showNotification(`Grid: ${size.width}×${size.height}`, 'info', 1200);
    }

    /**
     * Reajusta el grid a la geometría del modo activo si su tamaño sigue a la
     * pantalla. Lo llama SpecialModeController al activar un modo y al volver al
     * estándar (vía UIController).
     */
    refitToScreen() {
        if (this._followScreen) this._fitToScreen();
    }

    /**
     * Tamaño elegido a mano (sliders, presets, importación): deja de seguir a la
     * pantalla y sincroniza los controles.
     */
    onManualResize(gw, gh) {
        this._followScreen = false;
        this._syncAllGridDisplays(gw, gh);
    }

    /** Geometría de celda del modo activo (Triangle y Hex tienen la suya). */
    _activeGeometry() {
        const a = this.automaton;
        const M = SpecialEngineManager.MODES;
        if (a.specialMode === M.TRIANGLE && a.triangleEngine?.isActive) return GridGeometry.TRIANGLE;
        if (a.specialMode === M.HEXAGONAL && a.hexEngine?.isActive) return GridGeometry.HEX;
        return GridGeometry.RECT;
    }

    /**
     * Redimensiona al máximo grid que cabe en pantalla, sin tocar el zoom.
     * @returns {{width: number, height: number}|null} el tamaño nuevo, o null si no
     *   se pudo medir o ya tenía ese tamaño
     */
    _fitToScreen() {
        // 3D: el volumen tiene su propio tamaño y su lienzo sigue al área solo.
        // Lenia: el mundo es n × n con n potencia de 2 (lo elige su panel)
        const mode = this.automaton.specialMode;
        const M = SpecialEngineManager.MODES;
        if (mode === M.CA3D || mode === M.LENIA || mode === M.LENIA3D) return null;
        const area = measureCanvasArea();
        if (!area) return null;

        const automaton = this.automaton;
        const geometry = this._activeGeometry();
        const {width, height} = fitGridSize(area, automaton.cellSize, geometry);

        if (geometry === GridGeometry.HEX) {
            // Hex tiene su propio gridManager (cols×rows hex); onResize lo redimensiona
            const hgm = automaton.hexEngine.gridManager;
            if (hgm && hgm.width === width && hgm.height === height) return null;
        } else if (automaton.gridWidth === width && automaton.gridHeight === height) {
            return null;
        }

        automaton.resizeGrid(width, height);
        this._syncAllGridDisplays(width, height);
        this._syncPlayButton();   // resizeGrid detiene la simulación
        return {width, height};
    }

    // =========================================
    // TOGGLE DE GRILLA VISUAL
    // =========================================

    toggleGrid() {
        const newState = this.automaton.toggleGrid();
        const gridToggle = document.getElementById('gridToggle');
        if (gridToggle) gridToggle.classList.toggle('active', newState);
        this.automaton.render();
        return newState;
    }

    toggleHighlightsGrid() {
        const newState = this.automaton.toggleGridHighlights();
        const btn = document.getElementById('gridHighlightsToggle');
        if (btn) {
            const icon = btn.querySelector('i');
            if (icon) icon.className = newState ? 'fa-solid fa-border-all' : 'fa-solid fa-border-none';
        }
        this.automaton.render();
        return newState;
    }

    // =========================================
    // GRID RECTANGULAR — SLIDERS INDEPENDIENTES
    // =========================================

    _bindGridRectEvents() {
        const widthSlider = document.getElementById('gridWidth');
        const heightSlider = document.getElementById('gridHeight');
        const lockChk = document.getElementById('gridAspectLock');

        if (widthSlider) this._addEventListener(widthSlider, 'input', () => this.updateGridWidth());
        if (heightSlider) this._addEventListener(heightSlider, 'input', () => this.updateGridHeight());

        if (lockChk) {
            this._addEventListener(lockChk, 'change', () => {
                if (lockChk.checked) {
                    const w = parseInt(document.getElementById('gridWidth')?.value || this.automaton.gridWidth);
                    const h = parseInt(document.getElementById('gridHeight')?.value || this.automaton.gridHeight);
                    this._rectAspectRatio = h > 0 ? w / h : 1;
                }
            });
        }
    }

    updateGridWidth() {
        const slider = document.getElementById('gridWidth');
        if (!slider) return;
        this._syncAspectRatio('width', parseInt(slider.value));
        this._updateRectDisplays();
        this._scheduleRectResize();
    }

    updateGridHeight() {
        const slider = document.getElementById('gridHeight');
        if (!slider) return;
        this._syncAspectRatio('height', parseInt(slider.value));
        this._updateRectDisplays();
        this._scheduleRectResize();
    }

    /**
     * Si el candado de aspecto está activo, propaga el cambio al otro eje.
     * @param {'width'|'height'} axis
     * @param {number} value
     */
    _syncAspectRatio(axis, value) {
        const lockChk = document.getElementById('gridAspectLock');
        if (!lockChk?.checked) return;

        const ratio = this._rectAspectRatio || 1;
        const clamp = v => Math.max(20, Math.min(AppConfig.GRID.MAX_CELLS, Math.round(v)));

        if (axis === 'width') {
            const newH = clamp(value / ratio);
            const hSlider = document.getElementById('gridHeight');
            if (hSlider) {
                hSlider.value = newH;
                const hDisplay = document.getElementById('gridHeightValue');
                if (hDisplay) hDisplay.textContent = newH;
            }
        } else {
            const newW = clamp(value * ratio);
            const wSlider = document.getElementById('gridWidth');
            if (wSlider) {
                wSlider.value = newW;
                const wDisplay = document.getElementById('gridWidthValue');
                if (wDisplay) wDisplay.textContent = newW;
            }
        }
    }

    _scheduleRectResize() {
        if (this._gridSizeDebounceTimer) clearTimeout(this._gridSizeDebounceTimer);

        const w = parseInt(document.getElementById('gridWidth')?.value || this.automaton.gridWidth);
        const h = parseInt(document.getElementById('gridHeight')?.value || this.automaton.gridHeight);
        this._gridSizePendingValue = w;
        this._gridSizePendingHeight = h;

        this._gridSizeDebounceTimer = setTimeout(() => this._applyRectGridSizeChange(), 500);
    }

    _applyRectGridSizeChange() {
        const w = this._gridSizePendingValue;
        const h = this._gridSizePendingHeight;
        if (w == null || h == null) return;

        this._gridSizePendingValue = null;
        this._gridSizePendingHeight = undefined;

        if (this.automaton.isRunning) {
            this._stopAutomaton();
            eventBus.emit(Events.AUTOMATON_RUNNING_CHANGED, {isRunning: false});
            this._syncPlayButton();
        }

        this.automaton.resizeGrid(w, h);
        this._gridSizeDebounceTimer = null;
        this.onManualResize(w, h);
    }

    /**
     * Aplica un preset de dimensiones directamente (sin debounce).
     */
    applyGridPreset(w, h) {
        const wSlider = document.getElementById('gridWidth');
        const hSlider = document.getElementById('gridHeight');
        if (wSlider) wSlider.value = w;
        if (hSlider) hSlider.value = h;
        this._updateRectDisplays();
        this.automaton.resizeGrid(w, h);
        this._followScreen = false;
    }

    // =========================================
    // DISPLAYS
    // =========================================

    _updateRectDisplays() {
        const wSlider = document.getElementById('gridWidth');
        const hSlider = document.getElementById('gridHeight');
        const wDisplay = document.getElementById('gridWidthValue');
        const hDisplay = document.getElementById('gridHeightValue');
        if (wSlider && wDisplay) wDisplay.textContent = wSlider.value;
        if (hSlider && hDisplay) hDisplay.textContent = hSlider.value;

        const badge = document.getElementById('gridDimensionsBadge');
        if (badge) {
            const w = wSlider ? parseInt(wSlider.value) : this.automaton.gridWidth;
            const h = hSlider ? parseInt(hSlider.value) : this.automaton.gridHeight;
            badge.textContent = `${w}×${h}`;
            badge.classList.toggle('rect-badge', w !== h);
        }
    }

    /**
     * Sincroniza todos los displays (legacy + rect) con los valores gw/gh dados.
     * Usado por _fitToScreen y onManualResize.
     */
    _syncAllGridDisplays(gw, gh) {
        const _set = (id, prop, val) => {
            const el = document.getElementById(id);
            if (el) el[prop] = val;
        };
        _set('gridWidth', 'value', gw);
        _set('gridWidthValue', 'textContent', gw);
        _set('gridHeight', 'value', gh);
        _set('gridHeightValue', 'textContent', gh);

        const badge = document.getElementById('gridDimensionsBadge');
        if (badge) {
            badge.textContent = `${gw}×${gh}`;
            badge.classList.toggle('rect-badge', gw !== gh);
        }
    }

    // =========================================
    // INICIALIZACIÓN RECT UI (en app:ready)
    // =========================================

    _syncSlidersToAutomaton() {
        const w = this.automaton.gridWidth;
        const h = this.automaton.gridHeight;
        const wSlider = document.getElementById('gridWidth');
        const hSlider = document.getElementById('gridHeight');
        const wDisplay = document.getElementById('gridWidthValue');
        const hDisplay = document.getElementById('gridHeightValue');
        if (wSlider) wSlider.value = w;
        if (hSlider) hSlider.value = h;
        if (wDisplay) wDisplay.textContent = w;
        if (hDisplay) hDisplay.textContent = h;
        this._updateAspectRatioBadge(w, h);

        const badge = document.getElementById('gridDimensionsBadge');
        if (badge) {
            badge.textContent = `${w}×${h}`;
            badge.classList.toggle('rect-badge', w !== h);
        }
    }

    _setupAspectLockFeedback() {
        const lockChk = document.getElementById('gridAspectLock');
        const lockIcon = document.getElementById('gridAspectLockIcon');
        if (!lockChk) return;

        lockChk.addEventListener('change', () => {
            const locked = lockChk.checked;
            if (lockIcon) {
                lockIcon.innerHTML = locked
                    ? '<i class="fas fa-lock"></i>'
                    : '<i class="fas fa-link"></i>';
                lockIcon.classList.toggle('locked', locked);
            }
            if (locked) {
                const w = parseInt(document.getElementById('gridWidth')?.value || this.automaton.gridWidth);
                const h = parseInt(document.getElementById('gridHeight')?.value || this.automaton.gridHeight);
                this._rectAspectRatio = h > 0 ? w / h : 1;
                this._updateAspectRatioBadge(w, h);
            }
        });

        ['gridWidth', 'gridHeight'].forEach(id => {
            document.getElementById(id)?.addEventListener('input', () => {
                const w = parseInt(document.getElementById('gridWidth')?.value || this.automaton.gridWidth);
                const h = parseInt(document.getElementById('gridHeight')?.value || this.automaton.gridHeight);
                this._updateAspectRatioBadge(w, h);
            });
        });
    }

    _updateAspectRatioBadge(w, h) {
        const badge = document.getElementById('gridAspectRatioDisplay');
        if (!badge || !w || !h) return;
        const g = this._gcd(w, h);
        const rw = w / g;
        const rh = h / g;
        badge.textContent = (rw > 20 || rh > 20)
            ? `${(w / h).toFixed(2)}:1`
            : `${rw}:${rh}`;
    }

    /** Máximo común divisor (algoritmo de Euclides). */
    _gcd(a, b) {
        a = Math.abs(a);
        b = Math.abs(b);
        while (b) {
            [a, b] = [b, a % b];
        }
        return a;
    }

    _bindPresetButtons() {
        document.querySelectorAll('.btn-grid-preset[data-w]').forEach(btn => {
            btn.addEventListener('click', () => {
                const w = parseInt(btn.dataset.w);
                const h = parseInt(btn.dataset.h);
                if (!w || !h) return;

                const wSlider = document.getElementById('gridWidth');
                const hSlider = document.getElementById('gridHeight');
                if (wSlider) wSlider.value = w;
                if (hSlider) hSlider.value = h;

                this._updateRectDisplays();
                this._updateAspectRatioBadge(w, h);

                const lockChk = document.getElementById('gridAspectLock');
                const lockIcon = document.getElementById('gridAspectLockIcon');
                if (lockChk) lockChk.checked = false;
                if (lockIcon) {
                    lockIcon.innerHTML = '<i class="fas fa-link"></i>';
                    lockIcon.classList.remove('locked');
                }

                this.automaton.resizeGrid(w, h);
                this.onManualResize(w, h);
            });
        });
    }
}

export {GridController};