/**
 * scripts/app/automaton.js
 *
 * CellularAutomaton — Coordinador del autómata celular.
 *
 * Cambios ESM:
 *   - window.RULES / polling → rulesLoader.RULES + eventBus.once(Events.RULES_LOADED)
 *   - Todas las clases colaboradoras importadas explícitamente.
 *   - Sin `window.CellularAutomaton`.
 */

import {AppConfig} from '../utils/config.js';
import {eventBus, Events} from '../infrastructure/event-bus.js';

import {CellularAutomatonCore, CoreStateChange} from '../core/cellular-automaton.js';
import {NeighborhoodType, WrapMode} from '../core/neighborhood-calculator.js';
import {GridRenderer} from '../rendering/grid-renderer.js';
import {GridWorkerManager} from '../infrastructure/workers/grid-worker-manager.js';
import {SpecialEngineManager} from '../core/engines/special-engine-manager.js';
import {AnimationLoop} from './automaton-loop.js';
import {SimulationLimiter} from './simulator-limiter.js';
import {StateChange, StateManager} from './state-manager.js';
import {EditCoordinator} from './edit-coordinator.js';
import {rulesLoader} from '../config/rules-loader.js';
import {formatRuleString} from '../config/rules.js';

class CellularAutomaton {
    constructor(gridWidth = AppConfig.GRID.DEFAULT_WIDTH, gridHeight = gridWidth, cellSize = AppConfig.GRID.DEFAULT_CELL_SIZE) {
        // Compatibilidad con firma legacy: constructor(gridSize, cellSize)
        if (gridHeight >= 1 && gridHeight <= AppConfig.GRID.MAX_CELL_SIZE && gridWidth > AppConfig.GRID.MAX_CELL_SIZE) {
            cellSize = gridHeight;
            gridHeight = gridWidth;
        }

        this.gridWidth = Math.min(Math.max(gridWidth, AppConfig.GRID.MIN_CELLS), AppConfig.GRID.MAX_CELLS);
        this.gridHeight = Math.min(Math.max(gridHeight, AppConfig.GRID.MIN_CELLS), AppConfig.GRID.MAX_CELLS);
        this.cellSize = Math.min(Math.max(cellSize, AppConfig.GRID.MIN_CELL_SIZE), AppConfig.GRID.MAX_CELL_SIZE);

        // === CORE MATEMÁTICO ===
        this.core = new CellularAutomatonCore({
            width: this.gridWidth,
            height: this.gridHeight,
            rule: {birth: [3], survival: [2, 3]},
            neighborhoodType: NeighborhoodType.MOORE,
            neighborhoodRadius: AppConfig.NEIGHBORHOOD.DEFAULT_RADIUS,
            wrapEdges: true
        });

        // === STATE MANAGER ===
        this.stateManager = new StateManager(this.core.gridManager, {
            maxHistory: AppConfig.STATE.MAX_HISTORY,
            maxPopulationHistory: AppConfig.STATE.MAX_POPULATION_HISTORY
        });
        this.stateManager.on({
            onStateChange: (event) => this._handleStateChange(event)
        });
        this.stateManager.startTracking();

        this.core.on({
            onGeneration: (stats) => this._handleCoreGeneration(stats),
            onCellChange: (indices, count) => this._handleCoreCellChange(indices, count),
            onStateChange: (event) => this._handleCoreStateChange(event)
        });

        // === RENDERIZADO VISUAL ===
        this.renderer = new GridRenderer({
            canvas: document.getElementById('canvas'),
            container: document.getElementById('canvas-container'),
            gridWidth: this.gridWidth,
            gridHeight: this.gridHeight,
            cellSize: this.cellSize,
            showGrid: AppConfig.GRID.DEFAULT_SHOW_GRID ?? false,
            showActivityEffect: true,
            getCell: (x, y) => this.core.getCell(x, y),
            getRD2DState: (x, y) => this.rd2dEngine?.stateGrid?.[x]?.[y],
            isRD2DActive: () => this.specialMode === SpecialEngineManager.MODES.RD2D && this.rd2dEngine?.isActive,
            getGridWidth: () => this.gridWidth,
            getGridHeight: () => this.gridHeight,
            getGridColumns: () => this.core.gridManager.grid,
            showGridHighlights: AppConfig.GRID.DEFAULT_SHOW_HIGHLIGHTS ?? false
        });

        // === ESTADO DE EJECUCIÓN ===
        this.generation = 0;
        this._loop = new AnimationLoop({onStep: (steps) => this._step(steps)});

        // Pipeline del worker: timing e inicio del batch en vuelo.
        this._workerStartTime = null;
        this._workerN = 1;
        // N adaptativo (float, suavizado): pasos/frame elegidos para ~60fps en la
        // banda de máxima velocidad. Arranca conservador y sube al medir el costo.
        this._adaptiveN = 1;
        // Costo (EMA) de stats + render del batch de modos especiales: lo que
        // se descuenta del presupuesto de frame antes de decidir cuántos pasos.
        this._specialRenderMs = 0;
        // Pasos y cómputo recibidos de un motor con worker propio, a mostrar en el próximo frame
        this._engineFrame = null;

        // === WORKERS ===
        this._workerManager = new GridWorkerManager({
            workerPath: 'scripts/infrastructure/workers/automaton-worker.js',
            threshold: AppConfig.WORKER.THRESHOLD,
            getGridWidth: () => this.gridWidth,
            getGridHeight: () => this.gridHeight,
            getCore: () => this.core,
            onResult: ({generation, population, changedCells, changedCount}) => {
                if (this._isDestroyed) return;
                const tStep = performance.now();
                // Inicio y N del batch que acaba de completar (para medir su cómputo).
                const prevWorkerStart = this._workerStartTime;
                const completedN = this._workerN;
                this.generation = generation;
                this.stateManager.recordPopulation(population);
                if (changedCount > 0) {
                    for (let i = 0; i < changedCount; i++) {
                        this.renderer.markDirtyIndex(changedCells[i]);
                    }
                } else {
                    this.renderer.markAllDirty();
                }
                this.updateStats(population);
                this.checkLimits();
                this.renderer.updateActivityAges(changedCells, changedCount);

                // Ajustar el N adaptativo con el costo real del batch recién medido.
                if (prevWorkerStart && this._isMaxSpeed()) {
                    this._updateAdaptiveN(tStep - prevWorkerStart, completedN);
                }

                // PIPELINE: relanzar el worker ANTES de renderizar → computa el
                // próximo batch en paralelo con el render, eliminando el hueco
                // secuencial (worker ocioso esperando el próximo tick de RAF).
                // Pero SOLO flat-out si el nivel está capado (pide más pasos de los
                // que entran en un frame → compute-bound, sin ocio que aprovechar).
                // Si el nivel entra en el presupuesto (sub-cap), NO encadenamos: lo
                // pacea el interval del loop a ~60fps, así los niveles bajos de la
                // banda corren más lento (6<7<8). Va tras checkLimits() por el límite.
                const capped = this._isMaxSpeed() && this._loop.stepsPerFrame > this._adaptiveCap();
                const pipeline = this.isRunning && capped;
                if (pipeline) this._nextGenerationWorker(this._adaptiveCap());

                this.render();
                if (prevWorkerStart && this._perfVisible) {
                    const modeLabel = this._getPerfModeLabel();
                    this._debugTiming(modeLabel, prevWorkerStart, tStep, performance.now());
                }
                if (!pipeline) this._workerStartTime = null;
            },
            onError: () => {
                this.renderer.markAllDirty();
                this.render();
            }
        });
        this._workerManager.init();

        // === MOTORES ESPECIALES ===
        this._engineManager = new SpecialEngineManager({
            getRenderer: () => this.renderer,
            setRenderer: (r) => {
                this.renderer = r;
            },
            getCore: () => this.core,
            setCore: (c) => {
                this.core = c;
            },
            getGridWidth: () => this.gridWidth,
            getGridHeight: () => this.gridHeight,
            getCellSize: () => this.cellSize,
            getAutomaton: () => this
        });

        // === LÍMITES ===
        this._limiter = new SimulationLimiter({
            onLimitReached: () => {
                this.stop();
                eventBus.emit(Events.AUTOMATON_RUNNING_CHANGED, {isRunning: false});
            }
        });

        // === EDITOR ===
        this._editor = new EditCoordinator(this);

        // === EVENTOS GLOBALES ===
        this._cleanupResize = this._addEventListener(window, 'resize', () => {
            setTimeout(() => this.render(), 100);
        });

        this._init().catch(err => {
            console.error('Error inicializando autómata:', err);
        });
    }

    // =========================================
    // PROPIEDADES DELEGADAS
    // =========================================

    get canvas() {
        return this.renderer?.canvas;
    }

    get ctx() {
        return this.renderer?.ctx;
    }

    get showGrid() {
        return this.renderer?.getConfig('showGrid');
    }

    get grid() {
        return this.core?.gridManager?.grid;
    }

    set grid(value) {
        if (this.core?.gridManager) this.core.gridManager.grid = value;
    }

    get limitType() {
        return this._limiter.limitType;
    }

    get isLimitReached() {
        return this._limiter.isLimitReached;
    }

    set isLimitReached(v) {
        this._limiter.isLimitReached = v;
    }

    get rule() {
        return {
            birth: this.core?.ruleEngine?.birth || [3],
            survival: this.core?.ruleEngine?.survival || [2, 3]
        };
    }

    get neighborhoodType() {
        return this.core?.neighborhood?.type || NeighborhoodType.MOORE;
    }

    get neighborhoodRadius() {
        return this.core?.neighborhood?.radius || AppConfig.NEIGHBORHOOD.MIN_RADIUS;
    }

    /** Cantidad de vecinos de la vecindad activa (8 con Moore radio 1). */
    get neighborCount() {
        return this.core?.neighborhood?.getInfo().neighborCount ?? 8;
    }

    get wrapEdges() {
        return this.core?.neighborhood?.wrapEdges ?? true;
    }

    set wrapEdges(value) {
        this.core?.neighborhood?.configure({wrapEdges: value});
        this._workerManager?.updateConfig({
            wrapX: this.core.neighborhood.wrapX,
            wrapY: this.core.neighborhood.wrapY
        });
    }

    get wrapMode() {
        return this.core?.neighborhood?.wrapMode ?? WrapMode.BOTH;
    }

    set wrapMode(value) {
        this.core?.neighborhood?.configure({wrapMode: value});
        // Propagar al worker en caliente — no requiere reinit completo porque
        // solo cambia el comportamiento de borde, no el grid ni la regla.
        this._workerManager.updateConfig({
            wrapX: this.core.neighborhood.wrapX,
            wrapY: this.core.neighborhood.wrapY
        });
    }

    get undoCount() {
        return this.stateManager?.undoCount || 0;
    }

    get redoCount() {
        return this.stateManager?.redoCount || 0;
    }

    get canUndo() {
        return this.stateManager?.canUndo || false;
    }

    get canRedo() {
        return this.stateManager?.canRedo || false;
    }

    get populationHistory() {
        return this.stateManager?.populationHistory;
    }

    get specialMode() {
        return this._engineManager.specialMode;
    }

    set specialMode(v) {
        this._engineManager.specialMode = v;
    }

    get wolframEngine() {
        return this._engineManager.wolframEngine;
    }

    set wolframEngine(v) {
        this._engineManager.wolframEngine = v;
    }

    get rd2dEngine() {
        return this._engineManager.rd2dEngine;
    }

    set rd2dEngine(v) {
        this._engineManager.rd2dEngine = v;
    }

    get triangleEngine() {
        return this._engineManager.triangleEngine;
    }

    set triangleEngine(v) {
        this._engineManager.triangleEngine = v;
    }

    get uwEngine() {
        return this._engineManager.uwEngine;
    }

    set uwEngine(v) {
        this._engineManager.uwEngine = v;
    }

    get langtonEngine() {
        return this._engineManager.langtonEngine;
    }

    set langtonEngine(v) {
        this._engineManager.langtonEngine = v;
    }

    get wireworldEngine() {
        return this._engineManager.wireworldEngine;
    }

    set wireworldEngine(v) {
        this._engineManager.wireworldEngine = v;
    }

    get generationsEngine() {
        return this._engineManager.generationsEngine;
    }

    set generationsEngine(v) {
        this._engineManager.generationsEngine = v;
    }

    get hexEngine() {
        return this._engineManager.hexEngine;
    }

    set hexEngine(v) {
        this._engineManager.hexEngine = v;
    }

    get ca3dEngine() {
        return this._engineManager.ca3dEngine;
    }

    get leniaEngine() {
        return this._engineManager.leniaEngine;
    }

    get lenia3dEngine() {
        return this._engineManager.lenia3dEngine;
    }

    get worker() {
        return this._workerManager._worker;
    }

    get workerThreshold() {
        return this._workerManager.threshold;
    }

    get isWorkerProcessing() {
        return this._workerManager.isProcessing;
    }

    set isWorkerProcessing(v) {
        this._workerManager.isProcessing = v;
    }

    get isRunning() {
        return this._loop.isRunning;
    }

    set isRunning(_) { /* no-op — compatibilidad */
    }

    /**
     * Notación de una regla con la vecindad activa: "B3/S23" con Moore radio 1, o
     * HROT de Golly ("R5,C0,S34-58,B34-45,NM") con radio > 1, Von Neumann o custom.
     * @param {number[]} [birth]    — por defecto, la regla activa
     * @param {number[]} [survival]
     * @returns {string}
     */
    formatRule(birth = this.rule.birth, survival = this.rule.survival) {
        return formatRuleString(birth, survival, this.core?.neighborhood?.toHrot() ?? null);
    }

    // =========================================
    // INICIALIZACIÓN
    // =========================================

    async _init() {
        await this._initRule();
        this.renderer.markAllDirty();
        this.renderer.render({generation: 0});
        eventBus.emit(Events.AUTOMATON_READY, this);
    }

    /**
     * Aplica la regla por defecto (Conway) una vez que las reglas están disponibles.
     * Usa el evento Events.RULES_LOADED en lugar de polling activo sobre window.RULES.
     */
    async _initRule() {
        let rules = rulesLoader.RULES;

        // Si las reglas aún no están cargadas, esperar el evento con timeout de seguridad
        if (!rules || Object.keys(rules).length === 0) {
            rules = await Promise.race([
                new Promise(resolve => eventBus.once(Events.RULES_LOADED, ({rules}) => resolve(rules))),
                new Promise((_, reject) =>
                    setTimeout(() => reject(new Error('Timeout esperando rules:loaded')), 5000)
                )
            ]).catch(() => null);
        }

        if (!rules) return;

        const ruleKey = rules.conway ? 'conway' : Object.keys(rules)[0];
        if (ruleKey && rules[ruleKey]) {
            const rule = rules[ruleKey];
            this.core.setRule({birth: rule.birth, survival: rule.survival});
        }
    }

    // =========================================
    // CALLBACKS DEL CORE
    // =========================================

    _handleCoreGeneration(stats) {
        this.generation = stats.generation;
        this.stateManager.recordPopulation(stats.population);
        eventBus.emit(Events.STATS_UPDATED, stats);
    }

    _handleCoreCellChange(indices, count) {
        for (let i = 0; i < count; i++) {
            this.renderer.markDirtyIndex(indices[i]);
        }
    }

    _handleCoreStateChange(event) {
        switch (event.type) {
            case CoreStateChange.CLEAR:
                this.renderer.resetActivity();
                this.renderer.markAllDirty();
                break;
            case CoreStateChange.RESIZE:
                this.gridWidth = event.width ?? this.gridWidth;
                this.gridHeight = event.height ?? this.gridHeight;
                this.renderer.markAllDirty();
                break;
            case CoreStateChange.RULE_CHANGE:
                this.generation = 0;
                this.isLimitReached = false;
                this.renderer.markAllDirty();
                this.render();
                this._initWorker();
                eventBus.emit(Events.AUTOMATON_RULE_CHANGED, this.core.ruleEngine);
                break;
            case CoreStateChange.NEIGHBORHOOD_CHANGE:
                this.generation = 0;
                this.isLimitReached = false;
                this.renderer.markAllDirty();
                this._initWorker();
                eventBus.emit(Events.AUTOMATON_NEIGHBORHOOD_CHANGED, event.info);
                break;
            case CoreStateChange.DESERIALIZE:
                this.renderer.markAllDirty();
                this.updateStats();
                break;
        }
    }

    _handleStateChange(event) {
        switch (event.type) {
            case StateChange.CLEAR:
            case StateChange.RANDOMIZE:
            case StateChange.IMPORT:
            case StateChange.PASTE:
                this.renderer.markAllDirty();
                this.updateStats();
                this.render();
                break;
        }
    }

    // =========================================
    // WORKERS
    // =========================================

    _initWorker() {
        this._cleanupWorker();
        // Los modos con estado propio (Triangle, Hex, Lenia, 3D) no pasan por el
        // worker estándar: crearlo solo copiaría el grid
        if (this._engineManager.usesOwnWorker()) return;
        this._workerManager.init();
    }

    _syncWorkerGrid() {
        this._workerManager.syncGrid();
    }

    _cleanupWorker() {
        this._workerManager.cleanup();
    }

    // =========================================
    // GENERACIÓN — dispatch polimórfico
    // =========================================

    nextGeneration() {
        if (this.checkLimits()) return 0;
        const asyncEngine = this._engineManager.getAsyncEngine();
        if (asyncEngine) return asyncEngine.stepOnce() ? 1 : 0;
        const t0 = performance.now();
        return this.specialMode
            ? this._stepEngineMode(t0)
            : this._stepStandardMode(t0);
    }

    /**
     * Avanza un paso del motor especial activo y aplica el bookkeeping
     * (generación, stats, actividad, dirty) SIN renderizar ni medir tiempo.
     * Permite batchear N pasos por frame (stepsPerFrame) emitiendo un único
     * render() al final. Devuelve el descriptor del paso, o null si no hubo paso.
     *
     * @param {boolean} [deferStats=false] — no emitir stats en este paso: el
     *   llamador hace un único updateStats() al final del batch. Evita un
     *   recuento N² de población (y el evento/redibujo asociado) por paso.
     */
    _advanceEngineMode(deferStats = false) {
        const desc = this._engineManager.stepActive();
        if (!desc) return null;

        if (!desc.continued) {
            this.stop();
            eventBus.emit(Events.AUTOMATON_RUNNING_CHANGED, {isRunning: false});
            if (desc.stopMessage) console.debug(desc.stopMessage);
        }

        this.generation = desc.generation;
        if (deferStats) {
            // El motor mutó grid[][]: invalidar el baseline para que checkLimits()
            // (límite por población) recuente sobre el estado actual.
            this.core.invalidatePopulation();
        } else {
            // Paso suelto: cierra su propio lote antes de las stats
            const batchPopulation = this._engineManager.finishBatch();
            this.updateStats(desc.population ?? batchPopulation);
        }

        const cc = desc.changedCells;
        if (!desc.skipActivity) this.renderer.updateActivityAges(cc);
        if (desc.markDirtyFromCells) {
            for (let i = 0; i < cc.length; i++) {
                this.renderer.markDirty(cc[i] >>> 16, cc[i] & 0xFFFF);
            }
        }
        return desc;
    }

    _stepEngineMode(t0) {
        const desc = this._advanceEngineMode();
        if (!desc) return 0;
        const tStep = performance.now();
        this.render();
        this._debugTiming(desc.label, t0, tStep, performance.now());
        return 1;
    }

    /**
     * Estado nuevo de un motor con worker propio (Lenia 3D): respuesta a pasos
     * (steps > 0) o a una edición. Los pasos pendientes se vuelven a pedir enseguida,
     * así el worker no espera al render, que va una vez por frame aunque lleguen
     * varias respuestas.
     * @param {{steps: number, batchMs: number}} reply
     */
    onEngineUpdate({steps, batchMs}) {
        const engine = this._engineManager.getAsyncEngine();
        if (this._isDestroyed || !engine) return;
        this.generation = engine.generation;
        if (steps > 0 && this.isRunning) {
            if (engine.mass === 0) {
                this.stop();
                eventBus.emit(Events.AUTOMATON_RUNNING_CHANGED, {isRunning: false});
            } else {
                this.checkLimits();
            }
        }
        if (this.isRunning) engine.continueSteps(this._limiter.remainingSteps(this.generation));
        else engine.cancelSteps();

        if (this._engineFrame) {
            this._engineFrame.steps += steps;
            this._engineFrame.batchMs += batchMs;
            return;
        }
        this._engineFrame = {steps, batchMs};
        requestAnimationFrame(() => this._showEngineFrame());
    }

    /** Stats, render y tiempos de lo que llegó del worker desde el frame anterior. */
    _showEngineFrame() {
        const {steps, batchMs} = this._engineFrame;
        this._engineFrame = null;
        const engine = this._engineManager?.getAsyncEngine();
        if (this._isDestroyed || !engine) return;
        const t0 = performance.now();
        this.updateStats(engine.getPopulation());
        this.render();
        if (steps > 0) this._debugTiming('Lenia 3D', t0 - batchMs, t0, performance.now(), steps);
    }

    _stepStandardMode(t0) {
        const result = (this.worker && Math.max(this.gridWidth, this.gridHeight) >= AppConfig.WORKER.THRESHOLD)
            ? this._nextGenerationWorker()
            : this._nextGenerationCore();
        this._pendingStepT0 = t0;
        this._pendingStepTime = performance.now();
        return result;
    }

    // =========================================
    // WRAPPERS DE RENDERER
    // =========================================

    _resetRendererCanvas() {
        this.renderer.resizeCanvas();
    }

    _reGrid() {
        this.renderer.reGrid();
    }

    _resizeRenderer(gw, gh, cs) {
        this.renderer.resize(
            gw ?? this.gridWidth,
            gh ?? this.gridHeight,
            cs ?? this.cellSize
        );
    }

    _setRendererGridManager(gm) {
        this.renderer.setGridManager?.(gm);
    }

    // =========================================
    // CORE — PASO
    // =========================================

    _nextGenerationCore() {
        const stats = this.core.step();
        const changed = stats.births + stats.deaths;
        if (changed > this.gridWidth * this.gridHeight * 0.1) {
            this.renderer.markAllDirty();
        }
        this._checkLimitsWithPop(stats.population);
        this.renderer.updateActivityAges(stats.changedCells, stats.changedCount);
        return changed;
    }

    _nextGenerationWorker(stepsPerFrame = 1) {
        this._workerStartTime = performance.now();
        this._workerN = stepsPerFrame;
        this._workerManager.requestNextGeneration(stepsPerFrame);
        return 0;
    }

    /** True en la banda de máxima velocidad (niveles 6-10, interval mínimo). */
    _isMaxSpeed() {
        return this._loop.updateInterval <= AppConfig.WORKER.MAX_SPEED_INTERVAL_MS;
    }

    /** Tope de pasos/frame que entra en ~TARGET_FRAME_MS (N adaptativo redondeado). */
    _adaptiveCap() {
        return Math.max(1, Math.round(this._adaptiveN));
    }

    /**
     * Pasos/frame a pedir al worker. En máxima velocidad, el N del nivel pero
     * CAPADO a lo que entra en un frame de ~TARGET_FRAME_MS. Así 6-10 diferencian
     * hacia abajo desde el techo (6=1, 7=2, 8=4…) en vez de converger todos al
     * máximo; solo los niveles que superan el tope se igualan (ahí es imposible ir
     * más rápido). En grids chicos el tope es grande → diferenciación completa.
     * @param {number} levelSteps — stepsPerFrame del nivel actual
     */
    _effectiveStepsPerFrame(levelSteps) {
        if (this._isMaxSpeed()) return Math.min(levelSteps, this._adaptiveCap());
        return levelSteps;
    }

    /**
     * Lazo de control del N adaptativo. Mide el costo por paso del batch que
     * acaba de completar (workerMs / N) y despeja el N que haría durar el frame
     * ~TARGET_FRAME_MS, suavizado con EMA. Con el worker pipelineado gen/s queda
     * topado por el cómputo independiente de N, así que esto maximiza el fps sin
     * perder velocidad.
     * @param {number} workerMs   — cómputo del batch completado
     * @param {number} completedN — pasos de ese batch
     */
    _updateAdaptiveN(workerMs, completedN) {
        if (workerMs <= 0 || completedN <= 0) return;
        const perStep = workerMs / completedN;
        const idealN = AppConfig.WORKER.TARGET_FRAME_MS / perStep;
        const alpha = AppConfig.WORKER.ADAPTIVE_ALPHA;
        this._adaptiveN = alpha * idealN + (1 - alpha) * this._adaptiveN;
        this._adaptiveN = Math.min(Math.max(this._adaptiveN, 1), AppConfig.WORKER.MAX_ADAPTIVE_STEPS);
    }

    _getPerfModeLabel() {
        if (!this.specialMode) return 'Standard';
        return this.specialMode.name;
    }

    /**
     * @param {number} [nPerFrame] — pasos de este frame (default: N del worker)
     */
    _debugTiming(mode, t0, tStep, tRender, nPerFrame = this._workerN) {
        const stepMs = tStep - t0;
        const renderMs = tRender - tStep;
        const totalMs = tRender - t0;
        const alpha = 0.15;

        if (!this._perf || this._perf.mode !== mode) {
            this._perf = {
                stepMs, renderMs, totalMs,
                lastSecond: tRender, lastGenSnapshot: this.generation,
                genPerSec: 0, mode,
                // Cadencia de frames visibles: cada llamada a _debugTiming = un
                // frame renderizado. En la ruta worker esto ocurre 1 vez por
                // round-trip (N generaciones), así que fps y jitter delatan la
                // traba percibida aunque gen/s sea alto.
                fps: 0, frameMs: 0, frameJitterMs: 0, frameMaxMs: 0,
                nPerFrame,
                _frameCount: 0, _lastFrameTs: tRender, _frameMaxAccum: 0
            };
        } else {
            this._perf.stepMs = alpha * stepMs + (1 - alpha) * this._perf.stepMs;
            this._perf.renderMs = alpha * renderMs + (1 - alpha) * this._perf.renderMs;
            this._perf.totalMs = alpha * totalMs + (1 - alpha) * this._perf.totalMs;
            this._perf.mode = mode;

            const frameMs = tRender - this._perf._lastFrameTs;
            this._perf._lastFrameTs = tRender;
            this._perf.frameMs = alpha * frameMs + (1 - alpha) * this._perf.frameMs;
            this._perf.frameJitterMs =
                alpha * Math.abs(frameMs - this._perf.frameMs) + (1 - alpha) * this._perf.frameJitterMs;
            this._perf._frameCount++;
            if (frameMs > this._perf._frameMaxAccum) this._perf._frameMaxAccum = frameMs;
            this._perf.nPerFrame = nPerFrame;
        }

        if (tRender - this._perf.lastSecond >= 1000) {
            this._perf.genPerSec = this.generation - this._perf.lastGenSnapshot;
            this._perf.lastGenSnapshot = this.generation;
            this._perf.lastSecond = tRender;
            this._perf.fps = this._perf._frameCount;
            this._perf._frameCount = 0;
            this._perf.frameMaxMs = this._perf._frameMaxAccum;
            this._perf._frameMaxAccum = 0;
        }

        // Tiempos propios del renderer (modo 3D: subida del volumen y GPU); el
        // resto de los renderers no los define y el overlay los omite
        const extras = this.renderer?.getPerfExtras?.();
        this._perf.uploadMs = extras?.uploadMs;
        this._perf.gpuMs = extras?.gpuMs;

        if (this._perfVisible) eventBus.emit(Events.PERF_UPDATE, this._perf);

        if (!this._lastDebugLog || tRender - this._lastDebugLog >= 2000) {
            this._lastDebugLog = tRender;
            console.debug(
                `⏱ [${mode}] Gen ${this.generation} | ` +
                `step: ${stepMs.toFixed(2)}ms | render: ${renderMs.toFixed(2)}ms | ` +
                `total: ${totalMs.toFixed(2)}ms`
            );
        }
    }

    // =========================================
    // BUCLE DE ANIMACIÓN
    // =========================================

    _step(stepsPerFrame = 1) {
        const asyncEngine = this._engineManager.getAsyncEngine();
        if (asyncEngine) {
            // Solo pide los pasos de este frame: el estado llega por onEngineUpdate()
            if (this.checkLimits()) return;
            asyncEngine.requestSteps(
                Math.min(stepsPerFrame, this._limiter.remainingSteps(this.generation)),
                AppConfig.LENIA3D.RUN_BUDGET_MS
            );
            return;
        }
        if (this.specialMode) {
            // Batch de N pasos por frame con un único render al final (paridad
            // con la ruta estándar). checkLimits() por iteración replica el guard
            // de nextGeneration(); los motores marcan dirty dentro de su step(),
            // así que las marcas se acumulan y el render final las pinta todas.
            // Stats una sola vez por frame (como la ruta worker): un recuento de
            // población por paso dominaba el costo de Langton/Wolfram/UW.
            //
            // Tope por tiempo en la banda de máxima velocidad: sin worker, pasos
            // y render comparten el frame, así que N fijo en grids grandes daba
            // frames de cientos de ms (reproducción entrecortada). Cada nivel usa
            // min(N_nivel, lo que entra en MAIN_THREAD_FRAME_MS − render): en grids
            // chicos 7-10 conservan su N; en grandes convergen hacia ~60fps.
            const budgeted = stepsPerFrame > 1 && this._isMaxSpeed();
            const stepBudget = AppConfig.WORKER.MAIN_THREAD_FRAME_MS - this._specialRenderMs;
            const tBatch = performance.now();
            let tSteps = tBatch, steps = 0, lastDesc = null;
            for (let i = 0; i < stepsPerFrame; i++) {
                if (!this.isRunning) break;
                if (this.checkLimits()) break;
                const desc = this._advanceEngineMode(true);
                if (!desc) break;
                lastDesc = desc;
                steps++;
                tSteps = performance.now();
                // Cortar si un paso más (al costo medio del batch) no entra.
                if (budgeted && (tSteps - tBatch) * (steps + 1) / steps > stepBudget) break;
            }
            if (lastDesc) {
                // Cierre del lote (Triangle: sync de grid[][] + población en una
                // pasada). Es un costo fijo por frame como el render: entra en la
                // estimación que descuenta el presupuesto, y en el overlay como paso.
                const tLoop = tSteps;
                const batchPopulation = this._engineManager.finishBatch();
                tSteps = performance.now();
                this.updateStats(lastDesc.population ?? batchPopulation);
                this.render();
                const tEnd = performance.now();
                const alpha = AppConfig.WORKER.ADAPTIVE_ALPHA;
                this._specialRenderMs = alpha * (tEnd - tLoop) + (1 - alpha) * this._specialRenderMs;
                this._debugTiming(lastDesc.label, tBatch, tSteps, tEnd, steps);
            }
            return;
        }
        if (this._workerManager.isProcessing) return;

        if (this._workerManager.isAvailable) {
            // En la banda de máxima velocidad usamos N adaptativo; si no, el N del
            // nivel. Solo bootstrapea el primer batch: el pipeline en onResult
            // encadena los siguientes.
            this._nextGenerationWorker(this._effectiveStepsPerFrame(stepsPerFrame));
            return;
        }

        for (let i = 0; i < stepsPerFrame; i++) {
            if (!this.isRunning) break;
            if (this.nextGeneration() === 0) break;
        }
        this.render();
        if (this._pendingStepTime !== undefined) {
            const modeLabel = this._getPerfModeLabel();
            this._debugTiming(modeLabel, this._pendingStepT0, this._pendingStepTime, performance.now());
            this._pendingStepT0 = this._pendingStepTime = undefined;
        }
    }

    // =========================================
    // API PÚBLICA — consulta y configuración
    // =========================================

    render() {
        if (!this.renderer || this._isDestroyed) return;
        this.renderer.render({generation: this.generation});
    }

    _markAllDirty() {
        this.renderer?.markAllDirty();
    }

    setCell(x, y, state, markDirty = true) {
        if (markDirty && this.stateManager?.isTracking) {
            this.stateManager.saveState(this.generation);
        }
        const changed = this.core.setCell(x, y, state);
        if (changed) {
            this.renderer.markDirty(x, y);
            this._engineManager.onCellSet?.(x, y, state);
        }
        return changed;
    }

    getCell(x, y) {
        return this.core.getCell(x, y);
    }

    /**
     * @param {number[]} birth    — vecinos que hacen nacer una celda muerta
     * @param {number[]} survival — vecinos que mantienen viva una celda viva
     */
    setRule(birth, survival) {
        this.core.setRule({birth, survival});
    }

    resizeGrid(newWidth, newHeight = newWidth) {
        const w = Math.min(Math.max(newWidth, AppConfig.GRID.MIN_CELLS), AppConfig.GRID.MAX_CELLS);
        const h = Math.min(Math.max(newHeight, AppConfig.GRID.MIN_CELLS), AppConfig.GRID.MAX_CELLS);

        if (this.isRunning) {
            this.stop();
            eventBus.emit(Events.AUTOMATON_RUNNING_CHANGED, {isRunning: false});
        }

        this.core.resize(w, h);
        this.gridWidth = this.core.gridManager.width;
        this.gridHeight = this.core.gridManager.height;

        // Delegar resize a motores con geometría propia (Triangle, Hex) y
        // sincronizar dimensiones de RD2D. handledRenderer indica si el motor
        // ya ajustó su renderer — en ese caso no llamar renderer.resize().
        const {handledRenderer} = this._engineManager.onResize(this.gridWidth, this.gridHeight);
        if (!handledRenderer) {
            this.renderer.resize(this.gridWidth, this.gridHeight, this.cellSize);
        }

        this.renderer.markAllDirty();
        this.updateStats();
        this.render();

        if (Math.max(w, h) >= AppConfig.WORKER.THRESHOLD && !this._engineManager.usesOwnWorker()) {
            this._initWorker();
        } else {
            this._cleanupWorker();
        }

        eventBus.emit(Events.AUTOMATON_RESIZED, {width: w, height: h});
    }

    setCellSize(size) {
        const newSize = Math.min(Math.max(size, AppConfig.GRID.MIN_CELL_SIZE), AppConfig.GRID.MAX_CELL_SIZE);
        this.cellSize = newSize;

        const {handled} = this._engineManager.onCellSizeChange(this.gridWidth, this.gridHeight, newSize);
        if (!handled) {
            this.renderer.resize(this.gridWidth, this.gridHeight, newSize);
        }

        this.renderer.resetActivity();
        this.render();
    }

    setNeighborhoodType(type) {
        this.core.setNeighborhood({type});
    }

    setNeighborhoodRadius(radius) {
        this.core.setNeighborhood({radius});
    }

    updateStats(populationOverride = null) {
        // updateStats() solo se llama fuera del hot-loop estándar (ediciones,
        // resize, modos especiales): es el punto natural para invalidar el
        // baseline de población del core. Tras invalidar, getPopulation() hace
        // un único recuento fresco; el override (cuando lo hay) es autoritativo.
        // Los motores con población propia (Generations) recuentan desde su
        // stateGrid — grid[][] solo refleja el estado 1 y quedaría corto.
        this.core.invalidatePopulation();
        const population = populationOverride !== null
            ? populationOverride
            : (this._engineManager.getActivePopulation() ?? this.core.getPopulation());
        const cells = this._engineManager.getActiveCellCount() ?? this.gridWidth * this.gridHeight;
        const density = (population / cells * 100).toFixed(1);
        eventBus.emit(Events.STATS_UPDATED, {generation: this.generation, population, density});
    }

    checkLimits() {
        // El límite por población debe disparar sobre el mismo número que
        // muestra la UI: en Generations incluye las celdas moribundas.
        return this._limiter.check(this.generation, () =>
            this._engineManager.getActivePopulation() ?? this.core.getPopulation());
    }

    _checkLimitsWithPop(population) {
        return this._limiter.check(this.generation, () => population);
    }

    setLimit(type, value) {
        this._limiter.setLimit(type, value);
    }

    getCellFromMouse(e) {
        return this.renderer.getCellFromMouse(e);
    }

    toggleGrid() {
        const newState = this.renderer.toggleGrid();
        this.render();
        return newState;
    }

    toggleGridHighlights() {
        const newState = this.renderer.toggleGridHighlights();
        this.render();
        return newState;
    }

    setShowActivityEffect(enabled) {
        this.renderer.setConfig('showActivityEffect', enabled);
        this.render();
        return enabled;
    }

    setPerfVisible(visible) {
        this._perfVisible = visible;
        if (!visible) this._perf = null;
    }

    // =========================================
    // CONTROL DE EJECUCIÓN
    // =========================================

    toggleRunning() {
        if (this.checkLimits()) {
            this.isLimitReached = false;
            this.generation = 0;
            this.updateStats();
        }
        if (this._loop.isRunning) {
            this.stop();
        } else {
            this.start();
        }
        return this._loop.isRunning;
    }

    start() {
        if (this._loop.isRunning) return;
        if (!this.specialMode) this.renderer.markAllDirty();
        this._loop.start();
    }

    stop() {
        this._loop.stop();
    }

    setSpeed(level) {
        const result = this._loop.setSpeed(level);
        return result.interval;
    }

    // =========================================
    // DELEGACIÓN A EditCoordinator
    // =========================================

    randomize(density) {
        return this._editor.randomize(density);
    }

    clear() {
        return this._editor.clear();
    }

    copyArea(minX, minY, maxX, maxY) {
        return this._editor.copyArea(minX, minY, maxX, maxY);
    }

    async pasteArea(area, ox, oy) {
        return this._editor.pasteArea(area, ox, oy);
    }

    clearPatternCells(area, ox, oy) {
        return this._editor.clearPatternCells(area, ox, oy);
    }

    clearArea(minX, minY, maxX, maxY) {
        return this._editor.clearArea(minX, minY, maxX, maxY);
    }

    async importPattern(pat, cx, cy) {
        return this._editor.importPattern(pat, cx, cy);
    }

    exportPattern(bounds) {
        return this._editor.exportPattern(bounds);
    }

    exportWireworldState(name, desc) {
        return this._editor.exportWireworldState(name, desc);
    }

    importWireworldState(sg, pw, ph) {
        return this._editor.importWireworldState(sg, pw, ph);
    }

    shiftGrid(dx, dy) {
        return this._editor.shiftGrid(dx, dy);
    }

    undo() {
        return this._editor.undo();
    }

    redo() {
        return this._editor.redo();
    }

    // =========================================
    // MOTORES ESPECIALES
    // =========================================

    async _initSpecialEngine(engineName) {
        return this._engineManager.activate(engineName);
    }

    // =========================================
    // API DE DIBUJO
    // =========================================

    getCellCoords(clientX, clientY) {
        // Motores con geometría propia (Triangle, Hex) pasan las coordenadas
        // de cliente directamente al renderer. El path estándar las envuelve
        // en un objeto tipo Event para getCellFromMouse.
        const coords = this._engineManager.getCellCoords(clientX, clientY);
        if (coords !== null) return coords;
        return this.renderer.getCellFromMouse({clientX, clientY});
    }

    /**
     * Dibuja una celda en las coordenadas de getCellCoords().
     * @param {Object} coords
     * @param {number|boolean} state
     * @param {{render?: boolean}} [options] - render: false marca la celda sin
     *   refrescar stats ni render (trazos del pincel: un commitDraw() por lote)
     * @returns {boolean} si la celda cambió
     */
    drawCellAt(coords, state, {render = true} = {}) {
        const result = this._engineManager.onDrawCell(coords, state);
        if (result.handled) {
            if (result.changed) {
                this.renderer.markDirty(result.dirtyX, result.dirtyY);
                if (render) this.commitDraw();
            }
            return result.changed;
        }
        // Path estándar — grid rectangular
        const changed = this.setCell(coords.x, coords.y, state ? 1 : 0);
        if (changed && render) this.commitDraw();
        return changed;
    }

    /**
     * Refresca stats y render tras ediciones con drawCellAt(…, {render: false}).
     * Triangle y Hex cuentan la población en su propio grid (O(N), una vez por lote).
     */
    commitDraw() {
        this.updateStats(this._engineManager.getOwnGridPopulation());
        this.render();
    }

    getEngineStateAt(x, y) {
        if (this.specialMode === SpecialEngineManager.MODES.WIREWORLD && this.wireworldEngine?.isActive) {
            return this.wireworldEngine.stateGrid[x]?.[y] ?? 0;
        }
        return this.core.getCell(x, y);
    }

    /**
     * Las ediciones de motor aceptan {render: false} para los trazos del pincel:
     * marcan la celda sin stats ni render (el llamador refresca una vez por lote).
     */
    setEngineStateAt(x, y, state, {render = true} = {}) {
        if (this.specialMode === SpecialEngineManager.MODES.WIREWORLD && this.wireworldEngine?.isActive) {
            const changed = this.wireworldEngine.setStateAt(x, y, state);
            if (changed && render) {
                this.updateStats();
                this.render();
            }
            return changed;
        }
        return this.setCell(x, y, state);
    }

    eraseEngineAt(x, y, {render = true} = {}) {
        if (this.specialMode === SpecialEngineManager.MODES.LANGTON && this.langtonEngine?.isActive) {
            this.langtonEngine.eraseAt(x, y);
            this.renderer.markDirty(x, y);
            if (render) this.render();
            return;
        }
        const changed = this.setCell(x, y, 0);
        if (changed) {
            this.updateStats();
            this.render();
        }
    }

    addEngineAgentAt(x, y, dir = 0, {render = true} = {}) {
        if (this.specialMode === SpecialEngineManager.MODES.LANGTON && this.langtonEngine?.isActive) {
            this.langtonEngine.addAnt(x, y, dir);
            this.renderer.markDirty(x, y);
            if (render) this.render();
            return;
        }
        this.drawCellAt({x, y}, 1);
    }

    syncEngineAfterEdit() {
        this.renderer.resetActivity();
        const {specialMode, langtonEngine, rd2dEngine, wireworldEngine} = this;
        if (specialMode === SpecialEngineManager.MODES.LANGTON && langtonEngine?.isActive) langtonEngine.syncFromGrid();
        if (specialMode === SpecialEngineManager.MODES.RD2D && rd2dEngine?.isActive) rd2dEngine.syncFromGrid();
        if (specialMode === SpecialEngineManager.MODES.WIREWORLD && wireworldEngine?.isActive) wireworldEngine.syncFromGrid();
    }

    syncEngineAfterMove() {
        this.renderer.resetActivity();
        const {specialMode, rd2dEngine, wireworldEngine} = this;
        if (specialMode === SpecialEngineManager.MODES.RD2D && rd2dEngine?.isActive) rd2dEngine.syncFromGrid();
        if (specialMode === SpecialEngineManager.MODES.WIREWORLD && wireworldEngine?.isActive) wireworldEngine.syncFromGrid();
    }

    moveEngineAgents(srcX, srcY, srcW, srcH, dstX, dstY) {
        const {specialMode, langtonEngine} = this;
        if (specialMode === SpecialEngineManager.MODES.LANGTON && langtonEngine?.isActive) {
            langtonEngine.moveAgents(srcX, srcY, srcW, srcH, dstX, dstY);
        }
    }

    getActiveEngineInfo() {
        return this._engineManager.getActiveInfo();
    }

    // =========================================
    // LIFECYCLE
    // =========================================

    destroy() {
        if (this._isDestroyed) return;
        this.stop();

        try {
            this._cleanupResize?.();
        } catch (e) { /* ignorar */
        }
        this._cleanupResize = null;

        this._cleanupWorker();
        this.stateManager?.destroy();
        this.stateManager = null;
        this.renderer?.destroy();
        this.renderer = null;
        this.core?.destroy();
        this.core = null;
        this._loop?.destroy();
        this._loop = null;
        this._limiter?.destroy();
        this._limiter = null;
        this._engineManager?.destroy();
        this._engineManager = null;
        this._workerManager?.destroy();
        this._workerManager = null;
        this._editor = null;

        this._isDestroyed = true;
    }

    _addEventListener(target, event, handler, options) {
        target.addEventListener(event, handler, options);
        return () => target.removeEventListener(event, handler, options);
    }
}

export {CellularAutomaton};