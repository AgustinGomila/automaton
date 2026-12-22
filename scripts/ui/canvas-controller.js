/**
 * CanvasController - Gestiona toda la interacción con el canvas.
 *
 * Responsabilidad: eventos de mouse/touch, dibujo continuo,
 * selección de área, arrastre, y overlays visuales asociados.
 *
 * No conoce motores especiales, reglas ni estadísticas.
 */
import {eventBus, Events} from '../infrastructure/event-bus.js';
import {DrawingTool} from './drawing-tool.js';
import {StrokeSmoother} from './stroke-smoother.js';
import {SelectionManager} from './selection-manager.js';
import {mirrorSelectedPattern, rotateSelectedPattern} from '../config/patterns.js';
import {SpecialEngineManager} from '../core/engines/special-engine-manager.js';
import {t} from './i18n.js';

/** Delta de rueda (px) que completa un paso de zoom con Alt+rueda. */
const WHEEL_ZOOM_STEP_PX = 40;

/** px por línea al normalizar eventos wheel con deltaMode = DOM_DELTA_LINE. */
const WHEEL_LINE_PX = 16;

/**
 * Paso máximo entre puntos del trazo suavizado, en fracción de celda: con ≤ 1/3 de
 * celda ningún trazo saltea una celda en ninguna geometría (cuadrada, triángulo de
 * lado cellSize, hexágono de radio cellSize).
 */
const STROKE_STEP_CELLS = 1 / 3;

/**
 * Con el puntero quieto y el botón apretado, se completa el último tramo del trazo
 * (que espera la muestra siguiente para su tangente) tras este tiempo (ms).
 */
const STROKE_FLUSH_MS = 50;

class CanvasController {
    /**
     * @param {Object} options
     * @param {CellularAutomaton} options.automaton
     * @param {Object}   options.patternState    - Referencia compartida { pattern, key, rotation }
     * @param {Function} options.onUpdateDrawMode - () => void
     */
    constructor({automaton, patternState, onUpdateDrawMode, getPatternManager, onZoom}) {
        this.automaton = automaton;
        this._patternState = patternState;
        this._onUpdateDrawMode = onUpdateDrawMode || (() => {
        });
        this._getPatternManager = getPatternManager || (() => null);
        this._onZoom = onZoom || (() => false);

        // Zoom con Alt+rueda: delta acumulado hasta completar un paso
        this._wheelZoomAccum = 0;

        // Estado de interacción del canvas
        this.isMouseDown = false;
        this.lastCell = null;

        // Estado de teclado (escrito por UIController)
        this.shiftPressed = false;
        this._ctrlPressed = false;
        this._altPressed = false;

        // Pan toroidal (Alt+drag)
        this._isPanning = false;
        this._panLastCell = null;

        // Estado de dibujo WireWorld (determinado al inicio del drag)
        this._wwDrawState = null;

        // Trazo del pincel en curso: {smoother, drawAt, commit} (ver _beginStroke)
        this._stroke = null;
        this._strokeFlushTimer = null;

        // Herramienta bote de pintura
        this.bucketToolActive = false;

        // Estado visual
        this.showInfluenceArea = true;

        // Internos
        this._cleanups = [];
        this._mouseTimeout = null;
        this._throttledMouseMove = this._throttle(this._handleMouseMove.bind(this), 16);

        // Herramienta de dibujo: pincel continuo y flood fill
        this._drawingTool = new DrawingTool({
            automaton: this.automaton,
            getCtrlPressed: () => this._ctrlPressed
        });

        // Gestión de selección rectangular y arrastre
        this._selectionManager = new SelectionManager({
            automaton: this.automaton,
            getIsCopying: () => this._ctrlPressed && this.shiftPressed
        });

        this._bindEvents();
        this._setupSelectionDelegation();
    }

    // =========================================
    // PROXIES — SelectionManager state
    // Los accesos externos usan estos getters para leer el estado de selección
    // sin acoplar a la implementación interna de SelectionManager.
    // =========================================

    get selection() {
        return this._selectionManager.selection;
    }

    get selectionContent() {
        return this._selectionManager.selectionContent;
    }

    get isSelecting() {
        return this._selectionManager.isSelecting;
    }

    get isDragging() {
        return this._selectionManager.isDragging;
    }

    get ctrlPressed() {
        return this._ctrlPressed;
    }

    set ctrlPressed(val) {
        this._ctrlPressed = val;
        this._updateCursor();
    }

    get altPressed() {
        return this._altPressed;
    }

    set altPressed(val) {
        this._altPressed = val;
        this._updateCursor();
    }

    // Proxies públicos — llamados desde UIController y _setupSelectionDelegation
    clearSelection() {
        this._selectionManager.clearSelection();
    }

    deleteSelection() {
        this._selectionManager.deleteSelection();
    }

    cancelDrag() {
        this._selectionManager.cancelDrag();
    }

    // =========================================
    // LIFECYCLE
    // =========================================

    destroy() {
        if (this._mouseTimeout) clearTimeout(this._mouseTimeout);

        this._selectionManager.destroy();
        this._selectionManager = null;
        this._drawingTool = null;

        document.getElementById('patternPreview')?.remove();
        document.getElementById('influenceArea')?.remove();
        document.getElementById('selectionOverlay')?.remove();
        document.getElementById('selectionInfo')?.remove();
        document.getElementById('dragPreview')?.remove();

        this._cleanups.forEach(fn => {
            try {
                fn();
            } catch (e) {
            }
        });
        this._cleanups = [];

        this.automaton = null;
        this._patternState = null;
        this.lastCell = null;
    }

    // =========================================
    // BINDING
    // =========================================

    _bindEvents() {
        const canvas = document.getElementById('canvas');
        if (!canvas) return;

        this._addEventListener(canvas, 'mousedown', (e) => this._handleMouseDown(e));
        // pointermove (no mousemove) para getCoalescedEvents(): durante un trazo se
        // procesan todas las posiciones registradas, sin el throttle del hover
        this._addEventListener(canvas, 'pointermove', (e) => {
            if (e.pointerType === 'touch') return;   // el táctil tiene sus propios handlers
            if (this._stroke) this._handleMouseMove(e);
            else this._throttledMouseMove(e);
        });
        this._addEventListener(canvas, 'mouseup', (e) => this._handleMouseUp(e));
        this._addEventListener(canvas, 'mouseleave', () => this._handleMouseLeave());
        this._addEventListener(canvas, 'contextmenu', (e) => this._handleRightClick(e));

        // Alt+rueda: zoom centrado en el puntero. En el wrapper (no solo en el
        // canvas) para que también funcione sobre el marco y el área vacía.
        // passive:false para poder cancelar el scroll / la navegación del navegador.
        const wrapper = canvas.closest('.canvas-wrapper');
        if (wrapper) {
            this._addEventListener(wrapper, 'wheel', (e) => this._handleWheel(e, canvas, wrapper), {passive: false});
        }

        // Actualizar cursor cuando cambia el modo especial (activa/desactiva dibujo)
        const modeUnsub = eventBus.on(Events.AUTOMATON_MODE_CHANGED, () => this._updateCursor());
        this._cleanups.push(modeUnsub);

        this._setupTouchEvents();
    }

    _setupSelectionDelegation() {
        const container = document.querySelector('.canvas-controls');
        if (!container) return;

        const handler = (e) => {
            if (e.target.closest('#deleteSelectionBtn')) {
                e.preventDefault();
                this._selectionManager.deleteSelection();
            } else if (e.target.closest('#clearSelectionBtn')) {
                e.preventDefault();
                this._selectionManager.clearSelection();
            }
        };

        container.addEventListener('click', handler);
        this._cleanups.push(() => container.removeEventListener('click', handler));
    }

    _setupTouchEvents() {
        const canvas = document.getElementById('canvas');
        if (!canvas) return;

        let isTouchDrawing = false;

        this._addEventListener(canvas, 'touchstart', (e) => {
            if (e.touches.length !== 1) return;
            e.preventDefault();
            const touch = e.touches[0];
            const {x, y} = this.automaton.getCellFromMouse(touch);

            if (this._isLeniaActive() && this._patternState.pattern) {
                this._placeLeniaPattern(x, y);
            } else if (this._isLeniaActive()) {
                // Lenia: el pincel suave, como con el mouse
                isTouchDrawing = true;
                this.automaton.drawCellAt({x, y}, 1);
            } else if (this._patternState.pattern) {
                this.automaton.importPattern(this._patternState.pattern, x, y);
            } else {
                isTouchDrawing = true;
                this.automaton.setCell(x, y, !this.automaton.grid[x][y]);
                this.automaton.updateStats();
                this.automaton.render();
            }
        }, {passive: false});

        this._addEventListener(canvas, 'touchmove', (e) => {
            if (!isTouchDrawing || e.touches.length !== 1) return;
            e.preventDefault();
            const touch = e.touches[0];
            const {x, y} = this.automaton.getCellFromMouse(touch);
            if (this._isLeniaActive()) {
                this.automaton.drawCellAt({x, y}, 1);
                return;
            }
            this.automaton.setCell(x, y, true);
            this.automaton.updateStats();
            this.automaton.render();
        }, {passive: false});

        this._addEventListener(canvas, 'touchend', (e) => {
            e.preventDefault();
            isTouchDrawing = false;
        });
    }

    // =========================================
    // ZOOM — Alt + rueda
    // =========================================

    /**
     * Alt+rueda: un paso de zoom (±1 px/celda) manteniendo bajo el puntero el
     * mismo punto del grid. Sin Alt la rueda conserva el scroll nativo.
     *
     * El ancla se expresa como fracción del tamaño de display del canvas, por
     * lo que vale para cualquier geometría (rect, hex, triangular): todas
     * escalan su canvas en proporción a cellSize. Tras el zoom se corrige el
     * scroll del wrapper; si el canvas no desborda (centrado, sin scroll), el
     * navegador acota el scroll y el zoom queda anclado al centro.
     */
    _handleWheel(e, canvas, wrapper) {
        if (!e.altKey) return;
        e.preventDefault();

        // Normalizar a px: Firefox puede reportar líneas (deltaMode 1) o páginas (2)
        const scale = e.deltaMode === 1 ? WHEEL_LINE_PX : e.deltaMode === 2 ? wrapper.clientHeight : 1;
        const delta = e.deltaY * scale;
        if (delta === 0) return;

        // Acumular para que un touchpad (deltas chicos y continuos) no salte
        // varios niveles; un notch de rueda (~100 px) completa un paso.
        // Al invertir el sentido se descarta lo acumulado.
        if (Math.sign(delta) !== Math.sign(this._wheelZoomAccum)) this._wheelZoomAccum = 0;
        this._wheelZoomAccum += delta;
        if (Math.abs(this._wheelZoomAccum) < WHEEL_ZOOM_STEP_PX) return;
        const step = this._wheelZoomAccum < 0 ? 1 : -1;   // rueda arriba = acercar
        this._wheelZoomAccum = 0;

        const before = canvas.getBoundingClientRect();
        if (before.width === 0 || before.height === 0) return;
        const fx = (e.clientX - before.left) / before.width;
        const fy = (e.clientY - before.top) / before.height;

        if (!this._onZoom(this.automaton.cellSize + step)) return;

        // getBoundingClientRect fuerza el layout con el nuevo tamaño
        const after = canvas.getBoundingClientRect();
        wrapper.scrollLeft += after.left + fx * after.width - e.clientX;
        wrapper.scrollTop += after.top + fy * after.height - e.clientY;

        // Refrescar coordenadas y overlays (preview de patrón, área de
        // influencia) a la nueva escala sin esperar a que se mueva el ratón.
        if (e.target === canvas && !this.isMouseDown) this._handleMouseMove(e);
    }

    // =========================================
    // MOUSE HANDLERS
    // =========================================

    _handleMouseDown(e) {
        if (e.button !== 0) return;
        e.preventDefault();

        this.isMouseDown = true;
        // Un hover pendiente del throttle llegaría con una posición vieja
        this._throttledMouseMove.cancel();

        // Pan toroidal: Alt tiene prioridad sobre cualquier modo de dibujo
        if (this.altPressed) {
            // Para triangle/hex usamos coordenadas de celda propias; para el resto getCellFromMouse
            if (this.automaton.specialMode === SpecialEngineManager.MODES.TRIANGLE && this.automaton.triangleEngine?.isActive) {
                const result = this.automaton.getCellCoords(e.clientX, e.clientY);
                this._panLastCell = result ? {x: result.q, y: result.r} : null;
            } else if (this.automaton.specialMode === SpecialEngineManager.MODES.HEXAGONAL && this.automaton.hexEngine?.isActive) {
                const result = this.automaton.getCellCoords(e.clientX, e.clientY);
                this._panLastCell = result ? {x: result.col, y: result.row} : null;
            } else {
                const {x, y} = this.automaton.getCellFromMouse(e);
                this._panLastCell = {x, y};
                this.lastCell = {x, y};
            }
            this._isPanning = true;
            this._updateCursor();
            return;
        }

        if (this.automaton.specialMode === SpecialEngineManager.MODES.TRIANGLE && this.automaton.triangleEngine?.isActive) {
            // Patrón Random: randomizar el grid del engine, igual que la tecla A
            if (this._patternState?.pattern?.pattern === 'random') {
                const density = parseInt(document.getElementById('randomPercentage')?.value ?? 35, 10) / 100;
                const wasRunning = this.automaton.isRunning;
                if (wasRunning) this.automaton.stop();
                this.automaton.randomize(density);
                if (wasRunning) requestAnimationFrame(() => this.automaton.start());
                return;
            }
            const result = this.automaton.getCellCoords(e.clientX, e.clientY);
            if (result) {
                this.lastCell = {q: result.q, r: result.r, mode: SpecialEngineManager.MODES.TRIANGLE};
                this.automaton.drawCellAt(result, !this.ctrlPressed ? 1 : 0);
                this._beginStroke(e, (px, py) => this._drawOwnGridAt(px, py, 'q', 'r'),
                    () => this.automaton.commitDraw());
            }
            return;
        }

        if (this.automaton.specialMode === SpecialEngineManager.MODES.HEXAGONAL && this.automaton.hexEngine?.isActive) {
            // Patrón Random: randomizar el grid del engine, igual que la tecla A
            if (this._patternState?.pattern?.pattern === 'random') {
                const density = parseInt(document.getElementById('randomPercentage')?.value ?? 35, 10) / 100;
                const wasRunning = this.automaton.isRunning;
                if (wasRunning) this.automaton.stop();
                this.automaton.randomize(density);
                if (wasRunning) requestAnimationFrame(() => this.automaton.start());
                return;
            }
            const result = this.automaton.getCellCoords(e.clientX, e.clientY);
            if (result) {
                this.lastCell = {col: result.col, row: result.row, mode: SpecialEngineManager.MODES.HEXAGONAL};
                this.automaton.drawCellAt(result, !this.ctrlPressed ? 1 : 0);
                this._beginStroke(e, (px, py) => this._drawOwnGridAt(px, py, 'col', 'row'),
                    () => this.automaton.commitDraw());
            }
            return;
        }

        const {x, y} = this.automaton.getCellFromMouse(e);
        this.lastCell = {x, y};

        // Lenia: con una especie de la barra la coloca (Aleatorio: sopa); si no,
        // pincel suave del panel (Ctrl borra). Sin balde ni selección
        if (this._isLeniaActive() && this._patternState.pattern) {
            this._placeLeniaPattern(x, y);
            return;
        }
        if (this._isLeniaActive()) {
            const erase = this.ctrlPressed;
            this.automaton.drawCellAt({x, y}, erase ? 0 : 1);
            this._beginStroke(e, (px, py) => {
                const cell = this.automaton.getCellFromMouse({clientX: px, clientY: py});
                return this.automaton.drawCellAt(cell, erase ? 0 : 1, {render: false});
            }, () => this.automaton.commitDraw());
            return;
        }

        // El trazo del pincel (y de Langton/WireWorld) arranca desde la celda del clic
        this._drawingTool.beginStroke(x, y);

        // Bote de pintura: flood fill en el área cerrada
        if (this.bucketToolActive) {
            this._drawingTool.floodFill(x, y, !this.ctrlPressed ? 1 : 0);
            return;
        }

        if (this.shiftPressed && !this.ctrlPressed) {
            if (this.selection && this._selectionManager.isPointInSelection(x, y)) {
                this._selectionManager.startDrag(x, y, false);
            } else {
                this._selectionManager.startSelection(x, y);
            }
            return;
        }

        if (this.selection && this._selectionManager.isPointInSelection(x, y)) {
            this._selectionManager.startDrag(x, y, this.ctrlPressed && this.shiftPressed);
            return;
        }

        if (this._patternState.pattern) {
            const wasRunning = this.automaton.isRunning;
            if (wasRunning) this.automaton.stop();

            this.automaton.importPattern(this._patternState.pattern, x, y);

            if (wasRunning) {
                requestAnimationFrame(() => this.automaton.start());
            }
            return;
        }

        // Langton: clic coloca una hormiga / Ctrl+clic borra
        if (this.automaton.specialMode === SpecialEngineManager.MODES.LANGTON && this.automaton.langtonEngine?.isActive) {
            if (this.ctrlPressed) {
                this.automaton.eraseEngineAt(x, y);
            } else {
                this.automaton.addEngineAgentAt(x, y);
            }
            eventBus.emit(Events.AUTOMATON_RULE_CHANGED);
            this._beginStroke(e, (px, py) => this._drawLangtonAt(px, py), () => {
                    this.automaton.render();
                    eventBus.emit(Events.AUTOMATON_RULE_CHANGED);
                },
                () => this._applyLangton(this._drawingTool.flushStroke()));
            return;
        }

        // WireWorld: left-click toggle Conductor↔Vacío / drag usa el estado inicial
        if (this.automaton.specialMode === SpecialEngineManager.MODES.WIREWORLD && this.automaton.wireworldEngine?.isActive) {
            // Conductor → Vacío; cualquier otro estado → Conductor
            const newState = this.automaton.getEngineStateAt(x, y) === 3 ? 0 : 3;
            this._wwDrawState = newState;
            this.automaton.setEngineStateAt(x, y, newState);
            this._beginStroke(e, (px, py) => this._drawWireworldAt(px, py), () => this._commitRectStroke(),
                () => this._applyWireworld(this._drawingTool.flushStroke()));
            return;
        }

        const changed = this.automaton.setCell(x, y, !this.ctrlPressed);
        if (changed) {
            this.automaton.updateStats();
            this.automaton.render();
        }
        const tool = this._drawingTool;
        this._beginStroke(e, (px, py) => {
            const cell = this.automaton.getCellFromMouse({clientX: px, clientY: py});
            return tool.handleContinuousDrawing(cell.x, cell.y);
        }, () => this._commitRectStroke(), () => tool.paintCells(tool.flushStroke()));
    }

    // =========================================
    // TRAZO DEL PINCEL
    // =========================================

    /**
     * Inicia un trazo en la posición de `e` (el llamador ya dibujó esa celda).
     * @param {MouseEvent} e
     * @param {(clientX: number, clientY: number) => boolean} drawAt - dibuja en un
     *   punto del trazo, sin renderizar; devuelve si algo cambió
     * @param {() => void} commit - refresco una vez por lote (stats, render o evento)
     * @param {() => boolean} [flush] - dibuja lo que drawAt dejó pendiente (la última
     *   celda del filtro de L en el grid rectangular); devuelve si algo cambió
     */
    _beginStroke(e, drawAt, commit, flush = () => false) {
        const step = Math.max(0.5, this.automaton.cellSize * STROKE_STEP_CELLS);
        const smoother = new StrokeSmoother(step);
        smoother.begin(e.clientX, e.clientY);
        this._stroke = {smoother, drawAt, commit, flush, seq: 0};
    }

    /**
     * Avanza el trazo con todas las posiciones registradas desde el evento anterior
     * (getCoalescedEvents; sin soporte, la del evento), suavizadas por StrokeSmoother.
     * Un solo commit por evento.
     * @param {PointerEvent|MouseEvent} e
     */
    _continueStroke(e) {
        const stroke = this._stroke;
        const coalesced = e.getCoalescedEvents?.() ?? [];
        const samples = coalesced.length ? coalesced : [e];
        let changed = false;
        for (const sample of samples) {
            if (this._drawStrokePoints(stroke.smoother.add(sample.clientX, sample.clientY))) changed = true;
        }
        if (changed) stroke.commit();

        // Puntero quieto con el botón apretado: completar el último tramo. El timer
        // confirma en un rAF que no llegaron eventos (la entrada se despacha antes
        // de los rAF del frame): un hilo atrasado no debe cerrar tramos a mitad del
        // trazo, porque la tangente y la celda pendiente quedan fijas
        const seq = ++stroke.seq;
        clearTimeout(this._strokeFlushTimer);
        this._strokeFlushTimer = setTimeout(() => requestAnimationFrame(() => {
            if (this._stroke !== stroke || stroke.seq !== seq) return;
            let flushed = this._drawStrokePoints(stroke.smoother.flush());
            if (stroke.flush()) flushed = true;
            if (flushed) stroke.commit();
        }), STROKE_FLUSH_MS);
    }

    /**
     * Termina el trazo dibujando lo pendiente. La posición del mouseup no se agrega:
     * la del último pointermove es la misma y más precisa (MouseEvent redondea
     * clientX/Y a enteros; en zoom 1 ese redondeo retrocede una celda y forma una L).
     */
    _endStroke() {
        const stroke = this._stroke;
        if (!stroke) return;
        clearTimeout(this._strokeFlushTimer);
        this._stroke = null;
        let changed = this._drawStrokePointsOf(stroke, stroke.smoother.flush());
        if (stroke.flush()) changed = true;
        if (changed) stroke.commit();
        this._drawingTool.endStroke();
    }

    _drawStrokePoints(points) {
        return this._drawStrokePointsOf(this._stroke, points);
    }

    _drawStrokePointsOf(stroke, points) {
        let changed = false;
        for (let i = 0; i < points.length; i++) {
            if (stroke.drawAt(points[i].x, points[i].y)) changed = true;
        }
        return changed;
    }

    /** Commit de los trazos sobre el grid rectangular (pincel, WireWorld). */
    _commitRectStroke() {
        this.automaton.updateStats();
        this.automaton.render();
    }

    /**
     * Triangle / Hex: dibuja la celda bajo (px, py) si es distinta de la anterior.
     * kx/ky: nombres de las coordenadas del motor ('q'/'r' o 'col'/'row').
     */
    _drawOwnGridAt(px, py, kx, ky) {
        const coords = this.automaton.getCellCoords(px, py);
        if (!coords) return false;
        const last = this.lastCell;
        if (last && last[kx] === coords[kx] && last[ky] === coords[ky]) return false;
        this.lastCell = {[kx]: coords[kx], [ky]: coords[ky], mode: last?.mode};
        return this.automaton.drawCellAt(coords, !this.ctrlPressed ? 1 : 0, {render: false});
    }

    /** Langton: arrastrar coloca/borra hormigas a lo largo del trazo. */
    _drawLangtonAt(px, py) {
        const {x, y} = this.automaton.getCellFromMouse({clientX: px, clientY: py});
        return this._applyLangton(this._drawingTool.advanceStroke(x, y));
    }

    _applyLangton(cells) {
        for (const cell of cells) {
            if (this.ctrlPressed) {
                this.automaton.eraseEngineAt(cell.x, cell.y, {render: false});
            } else {
                this.automaton.addEngineAgentAt(cell.x, cell.y, 0, {render: false});
            }
        }
        return cells.length > 0;
    }

    /** WireWorld: arrastrar aplica el estado decidido al inicio del drag. */
    _drawWireworldAt(px, py) {
        const {x, y} = this.automaton.getCellFromMouse({clientX: px, clientY: py});
        return this._applyWireworld(this._drawingTool.advanceStroke(x, y));
    }

    _applyWireworld(cells) {
        if (this._wwDrawState === null) return false;
        let changed = false;
        for (const cell of cells) {
            if (this.automaton.setEngineStateAt(cell.x, cell.y, this._wwDrawState, {render: false})) changed = true;
        }
        return changed;
    }

    _handleMouseMove(e) {
        // Pan tiene prioridad sobre cualquier modo de dibujo
        if (this.isMouseDown && this._isPanning) {
            if (this.automaton.specialMode === SpecialEngineManager.MODES.TRIANGLE && this.automaton.triangleEngine?.isActive) {
                const result = this.automaton.getCellCoords(e.clientX, e.clientY);
                if (result && this._panLastCell) {
                    const dx = result.q - this._panLastCell.x;
                    const dy = result.r - this._panLastCell.y;
                    if (dx !== 0 || dy !== 0) {
                        this.automaton.shiftGrid(dx, dy);
                        this._panLastCell = {x: result.q, y: result.r};
                    }
                }
            } else if (this.automaton.specialMode === SpecialEngineManager.MODES.HEXAGONAL && this.automaton.hexEngine?.isActive) {
                const result = this.automaton.getCellCoords(e.clientX, e.clientY);
                if (result && this._panLastCell) {
                    const dx = result.col - this._panLastCell.x;
                    const dy = result.row - this._panLastCell.y;
                    if (dx !== 0 || dy !== 0) {
                        this.automaton.shiftGrid(dx, dy);
                        this._panLastCell = {x: result.col, y: result.row};
                    }
                }
            } else {
                const {x, y} = this.automaton.getCellFromMouse(e);
                if (this._panLastCell) {
                    const dx = x - this._panLastCell.x;
                    const dy = y - this._panLastCell.y;
                    if (dx !== 0 || dy !== 0) {
                        this.automaton.shiftGrid(dx, dy);
                        this._panLastCell = {x, y};
                    }
                }
            }
            return;
        }

        if (this.automaton.specialMode === SpecialEngineManager.MODES.TRIANGLE && this.automaton.triangleEngine?.isActive) {
            const result = this.automaton.getCellCoords(e.clientX, e.clientY);
            if (result) this._updateMouseCoords(result.q, result.r);
            if (this._stroke) this._continueStroke(e);
            return;
        }

        if (this.automaton.specialMode === SpecialEngineManager.MODES.HEXAGONAL && this.automaton.hexEngine?.isActive) {
            const result = this.automaton.getCellCoords(e.clientX, e.clientY);
            if (result) this._updateMouseCoords(result.col, result.row);
            if (this._stroke) this._continueStroke(e);
            return;
        }

        // Sin celda bajo el puntero (el 3D no tiene): nada que mostrar
        const cell = this.automaton.getCellFromMouse(e);
        if (!cell) return;
        const {x, y} = cell;
        this._updateMouseCoords(x, y);

        const influence = this._influenceApplies();
        if (this._patternState.pattern) {
            this._getPatternManager()?.showPatternPreview(x, y);
            if (influence) this._getPatternManager()?.showInfluenceArea(x, y);
        } else {
            this._getPatternManager()?.hidePatternPreview();
            if (influence && !this.selection) this._getPatternManager()?.showInfluenceArea(x, y);
        }

        if (this.isMouseDown) {
            if (this.isSelecting) {
                this._selectionManager.updateSelection(x, y);
            } else if (this.isDragging) {
                this._selectionManager.updateDrag(x, y);
            } else if (this._stroke) {
                this._continueStroke(e);
            }
        }
    }

    _handleMouseUp(e) {
        if (e.button !== 0) return;

        this._endStroke();
        this.isMouseDown = false;
        this._wwDrawState = null;

        if (this._isPanning) {
            this._isPanning = false;
            this._panLastCell = null;
            this._updateCursor();
            // El pan ya sincroniza el worker vía shiftGrid → no es necesario aquí.
            return;
        }

        if (this.isSelecting) this._selectionManager.endSelection();
        if (this.isDragging) this._selectionManager.endDrag();

        this.lastCell = null;
        this._drawingTool.endStroke();

        // Sincronizar el worker tras cualquier edición con el pincel (o con el
        // drag de selección). Sin esta llamada, en grids ≥ 600 donde el worker
        // está activo, las celdas dibujadas/pegadas manualmente no llegan al
        // worker: éste computa desde su estado interno y el XOR resultante
        // "congela" las celdas nuevas en vez de hacerlas evolucionar.
        this.automaton?._syncWorkerGrid();
    }

    _handleMouseLeave() {
        this._endStroke();
        this.isMouseDown = false;
        if (this._isPanning) {
            this._isPanning = false;
            this._panLastCell = null;
            this._updateCursor();
        }
        // Si hay selección en curso, NO la terminamos — los listeners de documento
        // siguen capturando mousemove/mouseup fuera del canvas.
        if (!this.isSelecting && this.isDragging) this._selectionManager.endDrag();

        this._getPatternManager()?.hidePatternPreview();
        if (this.showInfluenceArea) this._getPatternManager()?.hideInfluenceArea();

        this.lastCell = null;
        this._drawingTool.endStroke();

        // Sincronizar el worker por si el usuario dibujó y salió del canvas
        // sin soltar el botón (el mouseup no se dispara fuera del canvas).
        this.automaton?._syncWorkerGrid();
    }

    _handleRightClick(e) {
        e.preventDefault();

        // WireWorld: right-click sobre Head→Tail, sobre Tail→Head, sobre otro→Head
        if (this.automaton.specialMode === SpecialEngineManager.MODES.WIREWORLD && this.automaton.wireworldEngine?.isActive && !this._patternState.pattern) {
            const {x, y} = this.automaton.getCellFromMouse(e);
            const current = this.automaton.getEngineStateAt(x, y);
            const newState = current === 1 ? 2 : 1; // HEAD→TAIL, anything else→HEAD
            this.automaton.setEngineStateAt(x, y, newState);
            return false;
        }

        if (this._patternState.pattern && this._patternState.pattern.pattern !== 'random') {
            // Alt + clic derecho espeja el patrón tal como se ve; clic derecho rota 90°
            if (e.altKey) mirrorSelectedPattern(this._patternState);
            else rotateSelectedPattern(this._patternState);

            eventBus.emit(Events.PATTERN_ROTATION_CHANGED, {
                pattern: this._patternState.pattern,
                rotation: this._patternState.rotation
            });

            const {x, y} = this.automaton.getCellFromMouse(e);
            this._getPatternManager()?.showPatternPreview(x, y);
            if (this._influenceApplies()) this._getPatternManager()?.showInfluenceArea(x, y);
        }

        return false;
    }

    // =========================================

    /**
     * Lenia: coloca en (x, y) la especie seleccionada en la barra, tal como se ve
     * (LeniaController aplica su regla); Aleatorio siembra una sopa.
     */
    _placeLeniaPattern(x, y) {
        const selected = this._patternState.pattern;
        if (selected.pattern === 'random') {
            this.automaton.randomize(parseInt(document.getElementById('randomPercentage')?.value ?? 50, 10) / 100);
            return;
        }
        eventBus.emit(Events.LENIA_PLACE_REQUESTED, {key: this._patternState.key, pattern: selected.pattern, x, y});
    }

    /**
     * El área de influencia dibuja la vecindad Moore/Neumann del autómata: solo vale en
     * los motores donde su botón se ve (data-hide-in del botón rápido en index.html; en
     * Lenia, Wolfram, RD-2D o Langton la vecindad es otra o no existe).
     */
    _influenceApplies() {
        if (!this.showInfluenceArea) return false;
        const hideIn = document.getElementById('quickInfluenceToggle')?.dataset.hideIn;
        return !hideIn?.split(' ').includes(document.body.dataset.engine);
    }

    _isLeniaActive() {
        return this.automaton.specialMode === SpecialEngineManager.MODES.LENIA && !!this.automaton.leniaEngine?.isActive;
    }

    _updateMouseCoords(x, y) {
        const coords = document.getElementById('mouseCoords');
        if (!coords) return;
        if (typeof x === 'object' && x.q !== undefined) {
            coords.textContent = `Q: ${x.q}, R: ${x.r}`;
        } else {
            coords.textContent = t('header.coords', {x, y});
        }
    }

    // =========================================

    _updateCursor() {
        const canvas = document.getElementById('canvas');
        if (!canvas) return;

        if (this._isPanning) {
            canvas.style.cursor = 'grabbing';
        } else if (this.altPressed) {
            canvas.style.cursor = 'grab';
        } else if (this.bucketToolActive) {
            canvas.style.cursor = this.ctrlPressed
                ? 'url("data:image/svg+xml,<svg xmlns=\'http://www.w3.org/2000/svg\' width=\'20\' height=\'20\'><text y=\'16\' font-size=\'16\'>🪣</text></svg>") 2 18, cell'
                : 'url("data:image/svg+xml,<svg xmlns=\'http://www.w3.org/2000/svg\' width=\'20\' height=\'20\'><text y=\'16\' font-size=\'16\'>🪣</text></svg>") 2 18, cell';
        } else if (this.automaton.specialMode === SpecialEngineManager.MODES.LANGTON) {
            canvas.style.cursor = 'url("data:image/svg+xml,<svg xmlns=\'http://www.w3.org/2000/svg\' width=\'20\' height=\'20\'><text y=\'16\' font-size=\'16\'>🐜</text></svg>") 10 10, crosshair';
        } else if (this.automaton.specialMode === SpecialEngineManager.MODES.WIREWORLD) {
            canvas.style.cursor = 'url("data:image/svg+xml,<svg xmlns=\'http://www.w3.org/2000/svg\' width=\'20\' height=\'20\'><text y=\'16\' font-size=\'16\'>⚡</text></svg>") 10 10, crosshair';
        } else {
            canvas.style.cursor = this._ctrlPressed
                ? 'url("data:image/svg+xml,<svg xmlns=\'http://www.w3.org/2000/svg\' width=\'16\' height=\'16\'><circle cx=\'8\' cy=\'8\' r=\'6\' fill=\'%23ef4444\' opacity=\'0.8\'/></svg>") 8 8, crosshair'
                : 'crosshair';
        }
    }

    /** Throttle con llamada final diferida; cancel() descarta la llamada pendiente. */
    _throttle(func, limit) {
        let inThrottle = false;
        let lastArgs = null, lastContext = null;

        const throttled = (...args) => {
            if (!inThrottle) {
                func.apply(this, args);
                inThrottle = true;
                setTimeout(() => {
                    inThrottle = false;
                    if (lastArgs) {
                        func.apply(lastContext, lastArgs);
                        lastArgs = lastContext = null;
                    }
                }, limit);
            } else {
                lastArgs = args;
                lastContext = this;
            }
        };
        throttled.cancel = () => {
            lastArgs = lastContext = null;
        };
        return throttled;
    }

    _addEventListener(target, event, handler, options) {
        target.addEventListener(event, handler, options);
        this._cleanups.push(() => target.removeEventListener(event, handler, options));
    }
}

export {CanvasController};