/**
 * scripts/ui/ui-controller.js
 *
 * Coordinador de toda la interfaz de usuario.
 *
 * Cambios ESM:
 *   - window.RULES          → eliminado; rulesLoader importado por RuleController
 *   - window.patternManager → inyectado via options.getPatternManager()
 *   - window.t()            → importado de i18n.js
 *   - rotateSelectedPattern → importado de patterns.js
 *   - SpecialEngineManager  → importado para acceder a MODES
 *   - Todos los sub-controladores importados explícitamente.
 */

import {eventBus, Events} from '../infrastructure/event-bus.js';
import {i18n, t} from './i18n.js';
import {SpecialEngineManager} from '../core/engines/special-engine-manager.js';
import {rotateSelectedPattern} from '../config/patterns.js';
import {CanvasController} from './canvas-controller.js';
import {SpecialModeController} from './special-mode-controller.js';
import {GridController} from './grid-controller.js';
import {ImportExportController} from './import-export-controller.js';
import {NeighborhoodController, RuleController} from './rule-neighborhood-controller.js';
import {EffectsController} from './effects-controller.js';
import {DisplayController} from './display-controller.js';
import {PopulationChart} from './population-chart.js';
import {AppConfig} from '../utils/config.js';
import {LimitType} from '../app/simulator-limiter.js';
import {WrapMode} from '../core/neighborhood-calculator.js';
import {formatLeniaRule} from '../config/lenia-rules.js';

/**
 * Catálogo de teclas que escucha el atajo global de teclado (_handleKeyDown/Up).
 * Los modificadores (CONTROL/SHIFT/ALT) se comparan contra `e.key` crudo; el resto
 * contra `e.key.toLowerCase()`, por eso sus valores van en minúscula.
 */
const Keys = Object.freeze({
    CONTROL: 'Control',
    SHIFT: 'Shift',
    ALT: 'Alt',
    ESCAPE: 'escape',
    SPACE: ' ',
    DELETE: 'delete',
    PLUS: '+',
    MINUS: '-',
    QUESTION: '?',
    A: 'a',
    B: 'b',
    C: 'c',
    G: 'g',
    H: 'h',
    I: 'i',
    P: 'p',
    R: 'r',
    S: 's',
    Z: 'z',
});

class UIController {
    /**
     * @param {CellularAutomaton} automatonInstance
     * @param {Object} options
     * @param {Function} options.getPatternManager — () => PatternManager | null
     */
    constructor(automatonInstance, options = {}) {
        if (!automatonInstance) {
            throw new Error('UIController requiere una instancia de CellularAutomaton');
        }

        this.automaton = automatonInstance;
        this._getPatternManager = options.getPatternManager || (() => null);

        this.showInfluenceArea = true;
        this.patternsTwoRows = false;
        this.patternsCompactView = true;
        this.patternsSortByCount = false;
        this.patternsShowAll = false;

        this._cleanups = [];

        this._patternState = {pattern: null, key: null, rotation: 0, mirrored: false};

        // Sub-controladores
        this._canvasController = new CanvasController({
            automaton: this.automaton,
            patternState: this._patternState,
            onUpdateDrawMode: () => this._displayController?.updateDrawModeIndicator(),
            getPatternManager: () => this._getPatternManager(),
            onZoom: (size) => this._gridController?.setCellSize(size) ?? false
        });

        this._specialModeController = new SpecialModeController({
            automaton: this.automaton,
            onUpdateHeader: () => this._displayController?.updateHeaderInfo(),
            onSyncPlayButton: () => this._syncPlayButtonState(),
            onShowNotification: (msg, type, dur) => this._showNotification(msg, type, dur),
            onSyncActivityColors: (active) => this._syncActivityColorsBlock(active),
            onToggleActivityEffect: (enabled) => this._toggleActivityEffect(enabled),
            onModeChanged: () => this._gridController?.refitToScreen()
        });

        this._gridController = new GridController({
            automaton: this.automaton,
            onStopAutomaton: () => this._stopAutomaton(),
            onSyncPlayButton: () => this._syncPlayButtonState(),
            onShowNotification: (msg, type, dur) => this._showNotification(msg, type, dur),
            addEventListener: (t, e, h, o) => this._addEventListener(t, e, h, o)
        });

        this._importExportController = new ImportExportController({
            automaton: this.automaton,
            getSelection: () => this._canvasController?.selection,
            onShowNotification: (msg, type, dur) => this._showNotification(msg, type, dur),
            onGridResized: (width, height) => {
                // Tamaño elegido por el patrón importado, no por la pantalla. El
                // gridController sincroniza sliders W/H, displays y badge.
                this._gridController?.onManualResize(width, height);
            },
            onApplyRule: async (rule) => {
                // Campos vacíos antes de cambiar la vecindad: syncRuleFields no tiene
                // conteos que quitar (y avisar) de una regla que se va a reemplazar
                this._ruleController.clearRuleFields();
                this._neighborhoodController.applyNeighborhood(rule.neighborhood);
                await this._ruleController.applyRule(rule);
            },
            onActivateWireworld: () => this._specialModeController.selectMode(SpecialEngineManager.MODES.WIREWORLD),
            addEventListener: (target, event, handler, opts) =>
                this._addEventListener(target, event, handler, opts)
        });

        this._ruleController = new RuleController({
            automaton: this.automaton,
            onActivateGenerations: (b, s, c) => this._specialModeController.activateGenerationsMode(b, s, c),
            onDeactivateGenerations: () => this._specialModeController.deactivateGenerationsMode(),
            onUpdateHeader: () => this._displayController?.updateHeaderInfo(),
            onUpdateRuleInfo: (rule) => this._displayController?.updateRuleInfo(rule),
            onApplyRuleText: (text) => this._importExportController.applyRuleText(text),
            onShowNotification: (msg, type, duration) => this._showNotification(msg, type, duration),
            addEventListener: (t, e, h, o) => this._addEventListener(t, e, h, o)
        });

        this._neighborhoodController = new NeighborhoodController({
            automaton: this.automaton,
            onUpdateHeader: () => this._displayController?.updateHeaderInfo(),
            onUpdateNeighborhood: () => this._displayController?.updateNeighborhoodInfo(),
            addEventListener: (t, e, h, o) => this._addEventListener(t, e, h, o)
        });

        this._effectsController = new EffectsController({
            automaton: this.automaton,
            getShowInfluenceArea: () => this._canvasController.showInfluenceArea,
            setShowInfluenceArea: (v) => {
                this._canvasController.showInfluenceArea = v;
            },
            onHideInfluenceArea: () => this._getPatternManager()?.hideInfluenceArea(),
            addEventListener: (t, e, h, o) => this._addEventListener(t, e, h, o)
        });

        this._subscribeToAutomatonEvents();

        // _displayController debe crearse ANTES de _waitForRulesAndInit porque
        // loadRules() → _onUpdateRuleInfo(conway) → _displayController.updateRuleInfo()
        // se ejecuta sincrónicamente cuando las reglas ya están cargadas.
        this._displayController = new DisplayController(this.automaton, this._patternState);

        this._populationChart = new PopulationChart();

        this._waitForRulesAndInit();

        this._cleanups.push(
            i18n.onLocaleChange(() => this._onLocaleChanged())
        );
    }

    /**
     * Devuelve la referencia compartida del estado de patrón activo.
     * @returns {{ pattern: Object|null, key: string|null, rotation: number }}
     */
    getPatternState() {
        return this._patternState;
    }

    _onLocaleChanged() {
        this._ruleController?.updateRuleFormatHint();
        this._displayController?.updateHeaderInfo();
        this.updateSpeedDisplay();
        this._displayController?.updateNeighborhoodInfo();
        this._displayController?.updateDrawModeIndicator();

        const isRunning = this.automaton.isRunning;
        const playText = document.querySelector('#playBtn [data-i18n]');
        if (playText) {
            playText.textContent = t(isRunning ? 'controls.pause' : 'controls.play');
        }
    }

    _waitForRulesAndInit() {
        // Esperar event rules:loaded si las reglas aún no están
        const proceed = () => this._init();
        if (document.getElementById('ruleSelector')?.options?.length > 0) {
            proceed();
        } else {
            // Las reglas se cargan vía rulesLoader que ya emitió Events.RULES_LOADED
            // antes de construir UIController (ver main.js), por lo que siempre
            // llegamos aquí con las reglas disponibles. El eventBus.once es
            // un seguro ante condiciones de carrera en entornos lentos.
            const unsub = eventBus.on(Events.RULES_LOADED, () => {
                unsub();
                proceed();
            });
            // Llamar inmediatamente por si el evento ya ocurrió
            proceed();
        }
    }

    async _init() {
        this._bindEvents();
        this._bindAccordionEvents();
        this._bindKeyboardEvents();
        this._bindPatternEvents();
        this._neighborhoodController.bindEvents();
        this._bindPatternsControls();

        // Aplica al bucle el nivel inicial del slider: sin esto el AnimationLoop
        // conservaba su intervalo de construcción (100 ms, más lento que el 4x).
        this.updateSpeed();
        this._gridController.initDisplays();
        this._displayController?.updateNeighborhoodInfo();
        this._ruleController.loadRules();

        eventBus.on(Events.AUTOMATON_RUNNING_CHANGED, () => this._syncPlayButtonState());
        eventBus.on(Events.APP_READY, () => setTimeout(() => this._gridController.initGridRectUI(), 60));
    }

    // =========================================
    // LIFECYCLE & CLEANUP
    // =========================================

    destroy() {
        this._gridController?.destroy();
        this._gridController = null;
        this._canvasController?.destroy();
        this._canvasController = null;

        this._cleanups.forEach(cleanup => {
            try {
                cleanup();
            } catch (e) {
                console.warn('Error en cleanup:', e);
            }
        });
        this._cleanups = [];

        if (this._patternState?.pattern) this._patternState.pattern = null;
        if (this._patternState?.key) this._patternState.key = null;
        if (this._patternState?.rotation) this._patternState.rotation = 0;
        if (this._patternState?.mirrored) this._patternState.mirrored = false;

        this.automaton = null;
        this._patternState = null;

        this._effectsController?.destroy();
        this._effectsController = null;
        this._specialModeController?.destroy();
        this._specialModeController = null;
        this._displayController?.destroy();
        this._displayController = null;
        this._populationChart?.destroy();
        this._populationChart = null;
    }

    _addEventListener(target, event, handler, options) {
        target.addEventListener(event, handler, options);
        const cleanup = () => target.removeEventListener(event, handler, options);
        this._cleanups.push(cleanup);
        return cleanup;
    }

    _subscribeToAutomatonEvents() {
        const weakThis = new WeakRef(this);
        this._cleanups.push(
            eventBus.on(Events.STATS_UPDATED, (stats) => {
                weakThis.deref()?._displayController?.updateStats(stats);
            }),
            eventBus.on(Events.AUTOMATON_RULE_CHANGED, () => {
                weakThis.deref()?._displayController?.updateHeaderInfo();
            }),
            eventBus.on(Events.AUTOMATON_NEIGHBORHOOD_CHANGED, () => {
                const ui = weakThis.deref();
                if (ui) {
                    // Formato de los campos B/S según la nueva cantidad de vecinos
                    ui._ruleController?.syncRuleFields();
                    ui._displayController?.updateHeaderInfo();
                    ui._displayController?.updateNeighborhoodInfo();
                }
            }),
            eventBus.on(Events.AUTOMATON_WRAP_CHANGED, () => {
                const ui = weakThis.deref();
                if (ui) {
                    ui._displayController?.updateHeaderInfo();
                    ui._displayController?.updateNeighborhoodInfo();
                }
            })
        );
    }

    // =========================================
    // BINDING DE EVENTOS
    // =========================================

    _bindEvents() {
        this._addEventListener(document.getElementById('languageSelect'), 'change', (e) => {
            i18n.setLocale(e.target.value);
        });

        this._addEventListener(document.getElementById('playBtn'), 'click', () => this.togglePlay());
        this._addEventListener(document.getElementById('stepBtn'), 'click', () => this.step());
        this._addEventListener(document.getElementById('stepBackBtn'), 'click', () => this.undo());
        this._addEventListener(document.getElementById('clearBtn'), 'click', () => this.clear());
        this._addEventListener(document.getElementById('cancelPatternBtn'), 'click', () => {
            this.deselectPattern();
        });

        const randomBtn = document.getElementById('randomBtn');
        if (randomBtn) {
            this._addEventListener(randomBtn, 'click', () => {
                const percentage = this._getPercentage();
                this.automaton.randomize(percentage);
                // 3D: siembra propia (caja del panel, sopa de Lenia), no la densidad global
                const M = SpecialEngineManager.MODES;
                this._showNotification(
                    [M.CA3D, M.LENIA3D].includes(this.automaton.specialMode)
                        ? t('notif.ca3d.seeded')
                        : t('notif.randomized', {density: Math.round(percentage * 100)}),
                    'info', 1500
                );
                this._displayController?.updateHeaderInfo();
            });
        }

        this._addEventListener(document.getElementById('instructionsBtn'), 'click', () => {
            document.getElementById('instructionsModal').classList.add('show');
        });
        this._addEventListener(document.getElementById('closeModalBtn'), 'click', () => {
            document.getElementById('instructionsModal').classList.remove('show');
        });
        this._addEventListener(document.getElementById('instructionsModal'), 'click', (e) => {
            if (e.target.id === 'instructionsModal') {
                document.getElementById('instructionsModal').classList.remove('show');
            }
        });

        this._ruleController.bindEvents();
        this._effectsController.bindEvents();

        const wrapModeSelect = document.getElementById('wrapModeSelect');
        if (wrapModeSelect) {
            // Sincronizar select con el estado inicial del autómata
            wrapModeSelect.value = this.automaton.wrapMode;

            this._addEventListener(wrapModeSelect, 'change', () => {
                const mode = wrapModeSelect.value;
                this.automaton.wrapMode = mode;
                this.automaton._markAllDirty();
                this.automaton.render();
                this._displayController?.updateNeighborhoodInfo();
                if (this.automaton.specialMode === SpecialEngineManager.MODES.TRIANGLE && this.automaton.triangleEngine) {
                    this.automaton.triangleEngine.wrapEdges = (mode === WrapMode.BOTH);
                }
                eventBus.emit(Events.AUTOMATON_WRAP_CHANGED, {wrapMode: mode, wrap: mode === WrapMode.BOTH});
                wrapModeSelect.blur();
            });
        }

        this._bindRandomPercentageControl();

        // Lenia no usa el balde (su botón se oculta): activo de antes quedaría con el
        // cursor colgado. El patrón elegido lo resuelve el filtro de la barra (en Lenia
        // solo quedan sus especies)
        this._cleanups.push(eventBus.on(Events.AUTOMATON_MODE_CHANGED, ({mode}) => {
            if (mode !== SpecialEngineManager.MODES.LENIA) return;
            const cc = this._canvasController;
            if (cc?.bucketToolActive) {
                cc.bucketToolActive = false;
                document.getElementById('bucketToolBtn')?.classList.remove('active');
                cc._updateCursor();
            }
        }));

        const workerToggle = document.getElementById('workerToggle');
        if (workerToggle) {
            const syncWorkerToggle = () => {
                // Grid grande y modo que pasa por el worker estándar (no los de estado
                // propio): al salir de uno de ellos el worker vuelve con el cambio de modo
                const wantsWorker = Math.max(this.automaton.gridWidth, this.automaton.gridHeight)
                    >= AppConfig.WORKER.THRESHOLD && !this.automaton._engineManager.usesOwnWorker();
                if (wantsWorker && !this.automaton.worker) {
                    this.automaton._initWorker();
                } else if (!wantsWorker && this.automaton.worker) {
                    this.automaton._cleanupWorker();
                }
                workerToggle.checked = this.automaton.worker !== null;
            };
            syncWorkerToggle();
            this._cleanups.push(eventBus.on(Events.AUTOMATON_RESIZED, syncWorkerToggle));
            this._cleanups.push(eventBus.on(Events.AUTOMATON_MODE_CHANGED, syncWorkerToggle));
            this._addEventListener(workerToggle, 'change', (e) => {
                if (e.target.checked) {
                    this.automaton._initWorker();
                } else {
                    this.automaton._cleanupWorker();
                }
            });
        }

        this._addEventListener(document.getElementById('speedControl'), 'input', () => this.updateSpeed());
        this._addEventListener(document.getElementById('speedDown'), 'click', () => this.decreaseSpeed());
        this._addEventListener(document.getElementById('speedUp'), 'click', () => this.increaseSpeed());
        this._gridController.bindEvents();
        this._importExportController.bindEvents();
        this._addEventListener(document.getElementById('limitType'), 'change', () => this.updateLimitType());
        this._addEventListener(document.getElementById('limitValue'), 'input', () => this.updateLimitValue());

        // Solo visible en los modos de volumen, los únicos cuyo renderer tiene cámara
        const recenterBtn = document.getElementById('recenterBtn');
        if (recenterBtn) {
            this._addEventListener(recenterBtn, 'click', () => this.automaton.renderer.recenter?.());
        }

        const perfToggle = document.getElementById('perfToggle');
        if (perfToggle) {
            this._addEventListener(perfToggle, 'click', () => this._togglePerf());
        }
        this._cleanups.push(eventBus.on(Events.PERF_UPDATE, (perf) => this._updatePerfOverlay(perf)));
        const perfCopyBtn = document.getElementById('perfCopyBtn');
        if (perfCopyBtn) {
            this._addEventListener(perfCopyBtn, 'click', () => this._copyPerfReport(perfCopyBtn));
        }

        const chartToggle = document.getElementById('chartToggle');
        if (chartToggle) {
            this._addEventListener(chartToggle, 'click', () => this._toggleChart());
        }

        this._specialModeController.bindEvents();
    }

    _bindAccordionEvents() {
        document.querySelectorAll('.accordion-header').forEach(header => {
            this._addEventListener(header, 'click', (e) => {
                e.preventDefault();
                const isActive = header.classList.contains('active');
                if (isActive) {
                    header.classList.remove('active');
                } else {
                    header.classList.add('active');
                    if (header.dataset.accordion === 'neighborhood') {
                        requestAnimationFrame(() => {
                            this._renderNeighborhoodGrid(this.automaton.neighborhoodRadius);
                        });
                    }
                }
            });
        });
    }

    _bindRandomPercentageControl() {
        const slider = document.getElementById('randomPercentage');
        const display = document.getElementById('randomPercentageDisplay');
        if (!slider || !display) return;
        this._addEventListener(slider, 'input', () => {
            display.textContent = `${parseInt(slider.value, 10)}%`;
        });
    }

    _bindKeyboardEvents() {
        this._addEventListener(document, 'keydown', (e) => this._handleKeyDown(e));
        this._addEventListener(document, 'keyup', (e) => this._handleKeyUp(e));
    }

    _handleKeyDown(e) {
        if (e.key === Keys.CONTROL) this._canvasController.ctrlPressed = true;
        if (e.key === Keys.SHIFT) this._canvasController.shiftPressed = true;
        if (e.key === Keys.ALT) {
            e.preventDefault();
            this._canvasController.altPressed = true;
        }

        // 3D y Lenia: el estado no es el grid binario (sin deshacer, balde ni selección;
        // los de volumen tampoco tiene patrones ni líneas resaltadas); los atajos de simulación y
        // de vista siguen valiendo. En Lenia, R rota la especie elegida en la barra
        const mode = this.automaton.specialMode;
        const M = SpecialEngineManager.MODES;
        const isVolume = mode === M.CA3D || mode === M.LENIA3D;
        if (isVolume || mode === M.LENIA) {
            const k = e.key.toLowerCase();
            if ((e.ctrlKey && k === Keys.Z) || k === Keys.B || k === Keys.DELETE) return;
            if ((k === Keys.R || k === Keys.H) && isVolume) return;
            if (k === Keys.G && mode === M.LENIA3D) return;   // sin grilla ni cubos
        }
        if (mode === M.CA3D) {
            const k = e.key.toLowerCase();
            // G: borde de las celdas (opción del panel 3D), no la grilla 2D
            if (k === Keys.G && !e.ctrlKey && !e.altKey && !e.metaKey) {
                this._specialModeController?.toggleCA3DBorders();
                return;
            }
        }

        if (e.ctrlKey && e.key.toLowerCase() === Keys.Z && !e.shiftKey) {
            e.preventDefault();
            this.undo();
            return;
        }
        if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === Keys.Z) {
            e.preventDefault();
            this.redo();
            return;
        }

        switch (e.key.toLowerCase()) {
            case Keys.ESCAPE:
                this.deselectPattern();
                this._canvasController.cancelDrag();
                this._canvasController.clearSelection();
                if (this._canvasController.bucketToolActive) {
                    this._canvasController.bucketToolActive = false;
                    document.getElementById('bucketToolBtn')?.classList.remove('active');
                    this._canvasController._updateCursor();
                }
                break;
            case Keys.PLUS:
                this.increaseSpeed();
                break;
            case Keys.MINUS:
                this.decreaseSpeed();
                break;
            case Keys.SPACE:
                e.preventDefault();
                this.togglePlay();
                break;
            case Keys.S:
                this.step();
                break;
            case Keys.R:
                if (this._patternState.pattern?.pattern !== 'random') {
                    rotateSelectedPattern(this._patternState);
                    eventBus.emit(Events.PATTERN_ROTATION_CHANGED, {
                        pattern: this._patternState.pattern,
                        rotation: this._patternState.rotation
                    });
                }
                break;
            case Keys.B: {
                const cc = this._canvasController;
                cc.bucketToolActive = !cc.bucketToolActive;
                document.getElementById('bucketToolBtn')?.classList.toggle('active', cc.bucketToolActive);
                if (cc.bucketToolActive) this.deselectPattern();
                cc._updateCursor();
                break;
            }
            case Keys.A:
                this.randomize();
                break;
            case Keys.C:
                this.clear();
                break;
            case Keys.DELETE:
                if (this._canvasController.selection) {
                    e.preventDefault();
                    this._canvasController.deleteSelection();
                }
                break;
            case Keys.G:
                this.toggleGrid();
                break;
            case Keys.H:
                this.toggleHighlightsGrid();
                break;
            case Keys.I:
                this._togglePerf();
                break;
            case Keys.P:
                this._toggleChart();
                break;
            case Keys.QUESTION:
                e.preventDefault();
                document.getElementById('instructionsModal').classList.add('show');
                break;
        }
    }

    _handleKeyUp(e) {
        if (e.key === Keys.CONTROL) this._canvasController.ctrlPressed = false;
        if (e.key === Keys.SHIFT) this._canvasController.shiftPressed = false;
        if (e.key === Keys.ALT) this._canvasController.altPressed = false;
    }

    // =========================================
    // CONTROL PRINCIPAL
    // =========================================

    _syncPlayButtonState() {
        const isRunning = this.automaton.isRunning;
        const playIcon = document.getElementById('playIcon');
        const playBtn = document.getElementById('playBtn');
        const stepBtn = document.getElementById('stepBtn');
        if (playIcon) playIcon.className = isRunning ? 'fas fa-pause' : 'fas fa-play';
        const textEl = playBtn?.querySelector('span');
        if (textEl) textEl.textContent = t(isRunning ? 'controls.pause' : 'controls.play');
        if (stepBtn) stepBtn.disabled = isRunning;
    }

    togglePlay() {
        if (this.automaton.isLimitReached) {
            this.automaton.isLimitReached = false;
            this.automaton.generation = 0;
            this.automaton.updateStats();
        }
        const isRunning = this.automaton.toggleRunning();
        if (isRunning) {
            this.automaton.stateManager?.stopTracking();
        } else {
            this.automaton.stateManager?.startTracking();
        }
        this._syncPlayButtonState();
    }

    step() {
        this.automaton.stateManager?.saveState(this.automaton.generation);
        this.automaton.nextGeneration();
        this.automaton.render();
    }

    _getPercentage() {
        const slider = document.getElementById('randomPercentage');
        return slider ? parseInt(slider.value, 10) / 100 : 0.35;
    }

    randomize() {
        const wasRunning = this.automaton.isRunning;
        if (wasRunning) this.togglePlay();
        this.automaton.randomize(this._getPercentage());
        if (wasRunning) requestAnimationFrame(() => this.togglePlay());
    }

    _stopAutomaton() {
        this.automaton.stop();
        this.automaton.isRunning = false;
        eventBus.emit(Events.AUTOMATON_RUNNING_CHANGED, {isRunning: false});
    }

    clear() {
        if (this.automaton.isRunning) this._stopAutomaton();
        this.automaton.clear();
        this._syncPlayButtonState();
    }

    undo() {
        if (this.automaton.undoCount === 0) {
            this._showNotification(t('notif.noUndo'), 'warning', 1500);
            return;
        }
        if (this.automaton.undo()) {
            this._showNotification(t('notif.undo'), 'info', 1000);
        }
    }

    redo() {
        if (this.automaton.redoCount === 0) {
            this._showNotification(t('notif.noRedo'), 'warning', 1500);
            return;
        }
        if (this.automaton.redo()) {
            this._showNotification(t('notif.redo'), 'info', 1000);
        }
    }

    updateSpeed() {
        const slider = document.getElementById('speedControl');
        this.automaton.setSpeed(parseInt(slider.value));
        this.updateSpeedDisplay();
    }

    decreaseSpeed() {
        const slider = document.getElementById('speedControl');
        const value = parseInt(slider.value, 10);
        if (value <= 1) return;
        slider.value = value - 1;
        slider.dispatchEvent(new Event('input'));
    }

    increaseSpeed() {
        const slider = document.getElementById('speedControl');
        const value = parseInt(slider.value, 10);
        if (value >= 10) return;
        slider.value = value + 1;
        slider.dispatchEvent(new Event('input'));
    }

    updateSpeedDisplay() {
        const slider = document.getElementById('speedControl');
        const value = parseInt(slider.value);
        const speedTexts = [
            t('speed.very_slow'), t('speed.slow'), t('speed.normal'),
            t('speed.fast'), t('speed.very_fast')
        ];
        const index = Math.min(Math.max(Math.floor((value - 1) / 2), 0), speedTexts.length - 1);
        const display = document.getElementById('speedValue');
        if (display) display.textContent = `${speedTexts[index]} (${value}/10)`;
        const level = document.getElementById('speedLevel');
        if (level) level.textContent = `${value}x`;
    }

    updateGridSizeDisplay() {
        this._gridController.updateGridSizeDisplay();
    }

    updateCellSize() {
        this._gridController.updateCellSize();
    }

    updateCellSizeDisplay() {
        this._gridController.updateCellSizeDisplay();
    }

    autoSizeGrid() {
        this._gridController.autoSizeGrid();
    }

    toggleGrid() {
        return this._gridController.toggleGrid();
    }

    toggleHighlightsGrid() {
        return this._gridController.toggleHighlightsGrid();
    }

    _togglePerf() {
        const btn = document.getElementById('perfToggle');
        const overlay = document.getElementById('perfOverlay');
        if (!btn || !overlay) return;
        const active = btn.classList.toggle('active');
        overlay.style.display = active ? 'block' : 'none';
        this.automaton.setPerfVisible(active);
        if (active) {
            this._updatePerfOverlay({
                genPerSec: 0, stepMs: 0, renderMs: 0,
                mode: this.automaton.specialMode || 'Standard'
            });
        }
    }

    _updatePerfOverlay(perf) {
        const overlay = document.getElementById('perfOverlay');
        const rows = document.getElementById('perfRows');
        if (!overlay || !rows || overlay.style.display === 'none') return;
        this._lastPerf = perf;
        const stepMs = perf.stepMs.toFixed(1);
        const renderMs = perf.renderMs.toFixed(1);
        const totalMs = (perf.stepMs + perf.renderMs).toFixed(1);
        const fps = perf.fps ?? 0;
        const frameMs = (perf.frameMs ?? 0).toFixed(1);
        const jitterMs = (perf.frameJitterMs ?? 0).toFixed(1);
        const frameMaxMs = (perf.frameMaxMs ?? 0).toFixed(1);
        const cls = (ms) => ms < 16 ? '' : ms < 33 ? 'warn' : 'slow';
        // fps ≥50 fluido, 30-50 aceptable, <30 se percibe trabado
        const fpsCls = fps >= 50 ? '' : fps >= 30 ? 'warn' : 'slow';
        // Modo 3D: subida del volumen (dentro de render) y tiempo de GPU del ray marching
        const extraRows = (perf.uploadMs !== undefined
                ? `<div class="perf-row"><span class="perf-label">${t('perf.upload')}</span><span class="perf-value ${cls(perf.uploadMs)}">${perf.uploadMs.toFixed(2)}ms</span></div>`
                : '') +
            (perf.gpuMs !== undefined
                ? `<div class="perf-row"><span class="perf-label">GPU</span><span class="perf-value ${cls(perf.gpuMs ?? 0)}">${perf.gpuMs === null ? '—' : perf.gpuMs.toFixed(2) + 'ms'}</span></div>`
                : '');
        rows.innerHTML = `
            <div class="perf-row"><span class="perf-label">gen/s</span><span class="perf-value">${perf.genPerSec}</span></div>
            <div class="perf-row"><span class="perf-label">N/frame</span><span class="perf-value">${perf.nPerFrame ?? '-'}</span></div>
            <div class="perf-row"><span class="perf-label">fps</span><span class="perf-value ${fpsCls}">${fps}</span></div>
            <div class="perf-row"><span class="perf-label">frame</span><span class="perf-value ${cls(perf.frameMs ?? 0)}">${frameMs}ms</span></div>
            <div class="perf-row"><span class="perf-label">jitter</span><span class="perf-value ${cls(perf.frameJitterMs ?? 0)}">±${jitterMs}ms</span></div>
            <div class="perf-row"><span class="perf-label">frame max</span><span class="perf-value ${cls(perf.frameMaxMs ?? 0)}">${frameMaxMs}ms</span></div>
            <div class="perf-row"><span class="perf-label">step</span><span class="perf-value ${cls(perf.stepMs)}">${stepMs}ms</span></div>
            <div class="perf-row"><span class="perf-label">render</span><span class="perf-value ${cls(perf.renderMs)}">${renderMs}ms</span></div>${extraRows}
            <div class="perf-row"><span class="perf-label">total</span><span class="perf-value ${cls(perf.stepMs + perf.renderMs)}">${totalMs}ms</span></div>
            <div class="perf-row"><span class="perf-label">modo</span><span class="perf-value" style="color:var(--gray-text)">${perf.mode}</span></div>`;
    }

    /**
     * Texto con la última lectura del overlay y el contexto necesario para
     * compararla (modo, grid, zoom, velocidad), listo para pegar.
     * @returns {string}
     */
    _perfReportText() {
        const p = this._lastPerf ?? {};
        const a = this.automaton;
        const ms = (v) => (v ?? 0).toFixed(1) + ' ms';

        // Triangle y Hex simulan sobre su propio grid, distinto del rectangular
        const M = SpecialEngineManager.MODES;
        const engineGm = a.specialMode === M.TRIANGLE ? a.triangleEngine?.gridManager
            : a.specialMode === M.HEXAGONAL ? a.hexEngine?.gridManager : null;
        const speed = document.getElementById('speedControl')?.value ?? '?';
        const volume = a.specialMode === M.CA3D
            ? {size: a.ca3dEngine.sx, rule: `${a.ca3dEngine.cell} ${a.ca3dEngine.rule?.text}`}
            : a.specialMode === M.LENIA3D
                ? {size: a.lenia3dEngine.n, rule: formatLeniaRule(a.lenia3dEngine.params)}
                : null;
        const grid = volume
            ? `${volume.size}×${volume.size}×${volume.size} (${volume.rule}, ${a.renderer?.viewportSize ?? '?'} px)`
            : `${a.gridWidth}×${a.gridHeight}` +
            (engineGm ? ` (${a.specialMode} ${engineGm.width}×${engineGm.height})` : '');
        const gpuMs = p.gpuMs === undefined ? '' : ` · upload ${ms(p.uploadMs)} · GPU ${p.gpuMs === null ? 'n/a' : ms(p.gpuMs)}`;
        const gpuName = volume ? this.automaton.renderer?.gpuName : null;

        return [
            `Cellular Automaton — Perf overlay (${new Date().toLocaleString()})`,
            `Mode: ${p.mode ?? a.specialMode ?? 'Standard'} · ${volume ? 'Volume' : 'Grid'} ${grid} · ` +
            (volume ? '' : `Zoom ${a.cellSize}px · `) + `Speed ${speed}/10 · Gen ${a.generation}`,
            `gen/s ${p.genPerSec ?? 0} · N/frame ${p.nPerFrame ?? '-'} · fps ${p.fps ?? 0} · ` +
            `frame ${ms(p.frameMs)} · jitter ±${ms(p.frameJitterMs)} · frame max ${ms(p.frameMaxMs)}`,
            `step ${ms(p.stepMs)} · render ${ms(p.renderMs)}${gpuMs} · total ${ms((p.stepMs ?? 0) + (p.renderMs ?? 0))}`,
            ...(gpuName ? [`GPU: ${gpuName}`] : []),
            `Browser: ${navigator.userAgent}`,
        ].join('\n');
    }

    /** Copia _perfReportText() al portapapeles; el ícono confirma el resultado. */
    async _copyPerfReport(btn) {
        btn.blur();   // que Espacio/Enter no vuelvan a disparar el botón (atajos globales)
        const icon = btn.querySelector('i');
        let ok;
        try {
            await navigator.clipboard.writeText(this._perfReportText());
            ok = true;
        } catch {
            ok = false;   // sin permiso o sin contexto seguro (http fuera de localhost)
        }
        if (!icon) return;
        icon.className = ok ? 'fas fa-check' : 'fas fa-times';
        clearTimeout(this._perfCopyTimer);
        this._perfCopyTimer = setTimeout(() => icon.className = 'fas fa-copy', 1200);
    }

    _toggleChart() {
        const btn = document.getElementById('chartToggle');
        if (!btn || !this._populationChart) return;
        const active = btn.classList.toggle('active');
        if (active) this._populationChart.show(); else this._populationChart.hide();
    }

    toggleInfluenceArea() {
        this._effectsController.toggleInfluenceArea();
    }

    quickToggleInfluenceArea() {
        this._effectsController.quickToggleInfluenceArea();
    }

    toggleActivityEffect() {
        this._effectsController.toggleActivityEffect();
    }

    _toggleActivityEffect(v) {
        this._effectsController._toggleActivityEffect(v);
    }

    _syncActivityColorsBlock(active) {
        this._effectsController.syncActivityColorsBlock(active);
    }

    exportPattern() {
        this._importExportController.exportPattern();
    }

    importPatternFromFile() {
        this._importExportController.importPatternFromFile();
    }

    updateLimitType() {
        const select = document.getElementById('limitType');
        const valueGroup = document.getElementById('limitValueGroup');
        const limitValue = document.getElementById('limitValue');
        if (select.value === LimitType.NONE) {
            valueGroup.style.display = 'none';
            this.automaton.setLimit(LimitType.NONE, 0);
        } else {
            valueGroup.style.display = 'block';
            this.automaton.setLimit(select.value, parseInt(limitValue.value));
        }
        this.automaton.isLimitReached = false;
    }

    updateLimitValue() {
        const select = document.getElementById('limitType');
        const slider = document.getElementById('limitValue');
        const value = parseInt(slider.value);
        const display = document.getElementById('limitValueDisplay');
        if (display) display.textContent = value.toLocaleString();
        if (select.value !== LimitType.NONE) this.automaton.setLimit(select.value, value);
    }

    changeRule() {
        this._ruleController.changeRule();
    }

    applyCustomRule() {
        this._ruleController.applyCustomRule();
    }

    changeNeighborhoodType(type) {
        this._neighborhoodController.changeNeighborhoodType(type);
    }

    changeNeighborhoodRadius(radius) {
        this._neighborhoodController.changeNeighborhoodRadius(radius);
    }

    _renderNeighborhoodGrid(radius) {
        this._neighborhoodController.renderGrid(radius);
    }

    loadRules() {
        this._ruleController.loadRules();
    }

    _showNotification(message, type = 'info', duration = 2000) {
        const notification = document.createElement('div');
        notification.className = `notification notification-${type}`;
        notification.textContent = message;
        notification.style.cssText = `
            position:fixed;top:20px;right:20px;padding:12px 20px;
            background:${type === 'warning' ? '#f59e0b' : '#10b981'};
            color:white;border-radius:4px;font-size:14px;font-weight:500;
            z-index:10000;opacity:0;transform:translateY(-10px);
            transition:opacity .3s,transform .3s;pointer-events:none;`;
        document.body.appendChild(notification);
        requestAnimationFrame(() => {
            notification.style.opacity = '1';
            notification.style.transform = 'translateY(0)';
        });
        setTimeout(() => {
            notification.style.opacity = '0';
            notification.style.transform = 'translateY(-10px)';
            setTimeout(() => notification.parentNode?.removeChild(notification), 300);
        }, duration);
    }

    _bindPatternsControls() {
        const toggleRowsBtn = document.getElementById('patternsToggleRows');
        const toggleCompactBtn = document.getElementById('patternsToggleCompact');
        const toggleSortBtn = document.getElementById('patternsToggleSort');
        const bucketBtn = document.getElementById('bucketToolBtn');
        const container = document.getElementById('patternsContainer');

        if (bucketBtn) {
            this._addEventListener(bucketBtn, 'click', () => {
                const cc = this._canvasController;
                if (!cc) return;
                cc.bucketToolActive = !cc.bucketToolActive;
                bucketBtn.classList.toggle('active', cc.bucketToolActive);
                if (cc.bucketToolActive) this.deselectPattern();
                cc._updateCursor();
            });
        }

        this._cleanups.push(
            eventBus.on(Events.PATTERN_SELECTED, () => {
                if (this._canvasController?.bucketToolActive) {
                    this._canvasController.bucketToolActive = false;
                    document.getElementById('bucketToolBtn')?.classList.remove('active');
                    this._canvasController._updateCursor();
                }
                this._displayController?.updateDrawModeIndicator();
            })
        );

        if (toggleRowsBtn && container) {
            this._addEventListener(toggleRowsBtn, 'click', () => {
                this.patternsTwoRows = !this.patternsTwoRows;
                this._applyPatternsDisplayState();
            });
        }

        if (toggleCompactBtn && container) {
            this._addEventListener(toggleCompactBtn, 'click', () => {
                this.patternsCompactView = !this.patternsCompactView;
                this._applyPatternsDisplayState();
            });
        }

        const pm = this._getPatternManager();
        if (toggleSortBtn && pm) {
            this._addEventListener(toggleSortBtn, 'click', () => {
                this.patternsSortByCount = !this.patternsSortByCount;
                const icon = toggleSortBtn.querySelector('i');
                if (icon) icon.className = this.patternsSortByCount
                    ? 'fas fa-sort-numeric-down'
                    : 'fas fa-sort-alpha-down';
                pm.renderPatterns(this.patternsSortByCount);
            });
            pm.renderPatterns(false);
            toggleSortBtn.querySelector('i')?.classList.add('fa-sort-alpha-down');
        }

        // Aplicar estado inicial DESPUÉS de renderPatterns para que los botones existan.
        // PatternManager llama renderPatterns() en su constructor (antes de que UIController
        // corra), por lo que cualquier clase aplicada antes quedaría sin efecto sobre los
        // botones recién creados por ese primer render.
        // Además suscribimos patterns:rendered para re-aplicar el estado en cada re-render
        // posterior (cambio de regla, filtro, etc.) sin depender del orden de ejecución.
        this._applyPatternsDisplayState();
        this._cleanups.push(
            eventBus.on(Events.PATTERNS_RENDERED, () => this._applyPatternsDisplayState())
        );

        const showAllBtn = document.getElementById('patternsShowAll');
        if (showAllBtn && pm) {
            this._addEventListener(showAllBtn, 'click', () => {
                this.patternsShowAll = !this.patternsShowAll;
                showAllBtn.classList.toggle('active', this.patternsShowAll);
                pm.setShowAll(this.patternsShowAll);
            });
            this._cleanups.push(
                eventBus.on(Events.AUTOMATON_FILTER_CHANGED, () => {
                    if (this.patternsShowAll) {
                        this.patternsShowAll = false;
                        showAllBtn.classList.remove('active');
                        pm.setShowAll(false);
                    }
                })
            );
        }
    }

    _bindPatternEvents() {
        this._cleanups.push(
            eventBus.on(Events.PATTERN_SELECTED, () => this._displayController?.updateDrawModeIndicator()),
            eventBus.on(Events.PATTERN_UPDATED, () => this._displayController?.updateDrawModeIndicator()),
            eventBus.on(Events.PATTERN_CLEARED, () => this._displayController?.updateDrawModeIndicator())
        );

        const cancelBtn = document.getElementById('cancelPatternBtn');
        if (cancelBtn) {
            this._addEventListener(cancelBtn, 'click', () => this.deselectPattern());
        }
    }

    /**
     * Aplica el estado visual actual de filas y compacto al container y botones.
     * Llamado en el init y después de cada renderPatterns (via patterns:rendered).
     */
    _applyPatternsDisplayState() {
        const container = document.getElementById('patternsContainer');
        if (!container) return;

        container.classList.toggle('two-rows', this.patternsTwoRows);
        container.classList.toggle('compact-view', this.patternsCompactView);
        document.querySelectorAll('.pattern-btn-horizontal').forEach(btn => {
            btn.classList.toggle('compact', this.patternsCompactView);
        });

        const toggleRowsBtn = document.getElementById('patternsToggleRows');
        if (toggleRowsBtn) {
            const icon = toggleRowsBtn.querySelector('i');
            if (icon) icon.className = this.patternsTwoRows
                ? 'fas fa-grip-lines-vertical'
                : 'fas fa-grip-lines';
        }

        const toggleCompactBtn = document.getElementById('patternsToggleCompact');
        if (toggleCompactBtn) {
            const icon = toggleCompactBtn.querySelector('i');
            if (icon) icon.className = this.patternsCompactView ? 'fas fa-expand-alt' : 'fas fa-compress';
        }
    }

    deselectPattern() {
        this._patternState.pattern = null;
        this._patternState.key = null;
        this._patternState.rotation = 0;
        this._patternState.mirrored = false;

        document.querySelectorAll('.pattern-btn-horizontal').forEach(btn => {
            btn.classList.remove('active');
        });

        const nameEl = document.getElementById('patternNameMini');
        const detailsEl = document.getElementById('patternDetailsMini');
        const descEl = document.getElementById('patternDescriptionMini');
        if (nameEl) nameEl.textContent = t('patterns.select');
        if (detailsEl) detailsEl.textContent = t('patterns.details');
        if (descEl) descEl.textContent = '';

        this._getPatternManager()?.hidePatternPreview();
        this._getPatternManager()?.hideInfluenceArea();
        this._displayController?.updateDrawModeIndicator();
    }
}

export {UIController};