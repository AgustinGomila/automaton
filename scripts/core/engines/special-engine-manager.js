/**
 * scripts/core/engines/special-engine-manager.js
 *
 * Gestiona los motores especiales de simulación.
 *
 * Los motores de carga diferida (rd2d, wolfram, triangle, hex, etc.) se cargan
 * con `import()` dinámico la primera vez que se activan. El navegador cachea el
 * módulo, por lo que activaciones subsiguientes del mismo modo no producen
 * ninguna petición de red adicional.
 *
 * Cambios respecto a la versión global:
 *   - `_loadScript()` eliminado; reemplazado por `import()` en cada rama.
 *   - `typeof X === 'undefined'` eliminado; la asignación destructurada del
 *     módulo actúa como guard implícita.
 *   - Sin `window.SpecialEngineManager`.
 */

import {AppConfig} from '../../utils/config.js';
import {getActivePalette} from '../../config/palettes.js';
import {Cell3D} from '../../config/rules3d.js';

/**
 * Eje de evolución del motor Wolfram (autómata 1D que se dibuja fila a fila).
 * Vive aquí (módulo no-lazy que todos los consumidores ya importan) y no en
 * wolfram-engine.js, que se carga de forma diferida: importarlo desde la UI
 * forzaría la carga anticipada del motor. NO confundir con WrapMode, que reusa
 * 'horizontal'/'vertical' para el modo de borde del grid.
 */
export const WolframDirection = Object.freeze({
    VERTICAL: 'vertical',
    HORIZONTAL: 'horizontal',
});

class SpecialEngineManager {

    static MODES = Object.freeze({
        STANDARD: 'standard',
        WOLFRAM: 'wolfram',
        RD2D: 'rd2d',
        TRIANGLE: 'triangle',
        HEXAGONAL: 'hexagonal',
        ULAM_WARBURTON: 'ulam-warburton',
        LANGTON: 'langton',
        WIREWORLD: 'wireworld',
        GENERATIONS: 'generations',
        LENIA: 'lenia',
        LENIA3D: 'lenia3d',
        CA3D: 'ca3d'
    });

    constructor({
                    getRenderer, setRenderer, getCore, setCore,
                    getGridWidth, getGridHeight, getCellSize, getAutomaton
                }) {
        this._getRenderer = getRenderer;
        this._setRenderer = setRenderer;
        this._getCore = getCore;
        this._setCore = setCore;
        this._getGridWidth = getGridWidth || (() => AppConfig.GRID.DEFAULT_WIDTH);
        this._getGridHeight = getGridHeight || (() => AppConfig.GRID.DEFAULT_HEIGHT);
        this._getCellSize = getCellSize;
        this._getAutomaton = getAutomaton;
        this._measureArea = () => null;
        this._readSeed3D = () => ({radius: 8, density: 0.3});
        this._readCell3D = () => Cell3D.CUBE;
        this._readLeniaBrush = () => 6;
        this._onLenia3DError = () => {
        };

        this.specialMode = null;
        this._specialEngineLoaded = false;

        this.wolframEngine = null;
        this.rd2dEngine = null;
        this.triangleEngine = null;
        this.hexEngine = null;
        this.uwEngine = null;
        this.langtonEngine = null;
        this.wireworldEngine = null;
        this.generationsEngine = null;
        this.leniaEngine = null;
        this.lenia3dEngine = null;
        this.ca3dEngine = null;

        this._originalRenderer = null;
        this._originalCore = null;
    }

    // =========================================
    // DISPATCH DE PASO
    // =========================================

    stepActive() {
        switch (this.specialMode) {
            case SpecialEngineManager.MODES.RD2D:
                return this._describeStep(this.rd2dEngine, {
                    label: 'RD-2D', stopMessage: 'RD-2D: Simulación detenida (estable)'
                });
            case SpecialEngineManager.MODES.WOLFRAM:
                return this._describeStep(this.wolframEngine, {
                    label: 'Wolfram', stopMessage: 'Wolfram: Límite alcanzado'
                });
            case SpecialEngineManager.MODES.ULAM_WARBURTON:
                return this._describeStep(this.uwEngine, {
                    label: 'Ulam-Warburton', stopMessage: 'Ulam-Warburton: patrón estable'
                });
            case SpecialEngineManager.MODES.LANGTON:
                return this._describeStep(this.langtonEngine, {label: 'Langton'});
            case SpecialEngineManager.MODES.WIREWORLD:
                return this._describeStep(this.wireworldEngine, {label: 'WireWorld'});
            case SpecialEngineManager.MODES.GENERATIONS:
                return this._describeStep(this.generationsEngine, {
                    label: 'Generations', skipActivity: true
                });
            case SpecialEngineManager.MODES.TRIANGLE:
                return this._describeTriangleStep();
            case SpecialEngineManager.MODES.HEXAGONAL:
                return this._describeHexStep();
            case SpecialEngineManager.MODES.LENIA:
                if (!this.leniaEngine?.isActive) return null;
                // Población = masa Σ A; el paso marca el render completo (markAllDirty)
                return this._describeStep(this.leniaEngine, {
                    label: 'Lenia', stopMessage: 'Lenia: mundo vacío', skipActivity: true
                });
            case SpecialEngineManager.MODES.CA3D:
                return this._describeCA3DStep();
            default:
                return null;
        }
    }

    /**
     * Motor activo que calcula los pasos en su propio worker (Lenia 3D), o null. No
     * pasa por stepActive(): el bucle le pide pasos y el estado llega después, por
     * automaton.onEngineUpdate().
     */
    getAsyncEngine() {
        return this.specialMode === SpecialEngineManager.MODES.LENIA3D && this.lenia3dEngine?.isActive
            ? this.lenia3dEngine : null;
    }

    _describeStep(engine, {label, stopMessage = null, skipActivity = false}) {
        const continued = engine.step();
        return {
            continued, label, stopMessage,
            generation: engine.generation,
            changedCells: engine.getChangedCells(),
            // Motores con población propia (Generations: estados ≠ 0 en su
            // stateGrid) la reportan post-step en O(1); el resto usa el
            // recuento del core sobre grid[][].
            population: engine.getPopulation?.() ?? null,
            markDirtyFromCells: false,
            skipActivity
        };
    }

    _describeTriangleStep() {
        if (!this.triangleEngine?.gridManager) return null;
        const engine = this.triangleEngine;
        engine.step();
        return {
            continued: true,
            label: 'Triangle',
            stopMessage: null,
            generation: engine.generation,
            changedCells: engine.getChangedCells(),
            population: null,
            // Los renderers de Triangle repintan todo en cada render: marcar dirty
            // por celda cambiada (hasta millones por paso) sería trabajo descartado
            markDirtyFromCells: false,
            skipActivity: true
        };
    }

    _describeHexStep() {
        if (!this.hexEngine?.gridManager) return null;
        const engine = this.hexEngine;
        engine._stepSync();
        engine.automaton.renderer.updateActivityAges?.(engine._changedCells);
        const population = engine.getPopulation();
        return {
            continued: true,
            label: 'Hexagonal',
            stopMessage: null,
            generation: engine.generation,
            changedCells: [],
            population,
            markDirtyFromCells: false,
            skipActivity: true
        };
    }

    _describeCA3DStep() {
        const engine = this.ca3dEngine;
        if (!engine?.isActive) return null;
        engine.step();
        const population = engine.getPopulation();
        return {
            // Volumen vacío: nada puede nacer (B0 aparte), se detiene como Wolfram
            continued: population > 0 || engine.rule.birth[0] === 1,
            label: '3D',
            stopMessage: '3D: sin células',
            generation: engine.generation,
            changedCells: [],
            population,
            // El renderer sube el volumen entero y compara con la subida anterior
            markDirtyFromCells: false,
            skipActivity: true
        };
    }

    // =========================================
    // INFO DEL MOTOR ACTIVO
    // =========================================

    /**
     * Población del motor activo recontada desde su stateGrid, o null si el
     * modo activo no lleva población propia (su grid[][] ya refleja todo lo
     * no-vacío y el recuento del core es correcto).
     *
     * O(N): pensado para los caminos fríos (ediciones vía updateStats, límite
     * por población). El hot-loop usa el contador incremental que el motor
     * reporta en _describeStep.
     */
    getActivePopulation() {
        if (this.specialMode === SpecialEngineManager.MODES.GENERATIONS && this.generationsEngine?.isActive) {
            return this.generationsEngine.recountPopulation();
        }
        // Triangle: triángulos vivos, la misma cifra que al dibujar (commitDraw);
        // grid[][] es una aproximación (celda viva si lo están sus 2 triángulos)
        if (this.specialMode === SpecialEngineManager.MODES.TRIANGLE && this.triangleEngine?.isActive) {
            return this.triangleEngine.gridManager.countPopulation();
        }
        // 3D: contador incremental del motor, O(1)
        if (this.specialMode === SpecialEngineManager.MODES.CA3D && this.ca3dEngine?.isActive) {
            return this.ca3dEngine.getPopulation();
        }
        // Lenia: masa Σ A del último paso o edición, O(1)
        if (this.specialMode === SpecialEngineManager.MODES.LENIA && this.leniaEngine?.isActive) {
            return this.leniaEngine.getPopulation();
        }
        // Lenia 3D: masa del último estado recibido del worker, O(1)
        return this.getAsyncEngine()?.getPopulation() ?? null;
    }

    /**
     * Celdas del grid propio del motor activo para la densidad, o null si es el
     * rectangular. Triangle tiene 2 triángulos por celda rectangular.
     * @returns {number|null}
     */
    getActiveCellCount() {
        if (this.specialMode === SpecialEngineManager.MODES.TRIANGLE && this.triangleEngine?.isActive) {
            const {width, height} = this.triangleEngine.gridManager;
            return width * height;
        }
        if (this.specialMode === SpecialEngineManager.MODES.CA3D && this.ca3dEngine?.isActive) {
            return this.ca3dEngine.cellCount;
        }
        return this.getAsyncEngine()?.cellCount ?? null;
    }

    /**
     * Cierra un lote de pasos del motor activo (tras el último paso del frame).
     * Triangle sincroniza grid[][] y cuenta la población en una sola pasada, y
     * avanza un frame el efecto de actividad (los pasos solo registran cambios).
     * @returns {number|null} población, o null si el motor no la calcula aquí
     */
    finishBatch() {
        if (this.specialMode === SpecialEngineManager.MODES.TRIANGLE && this.triangleEngine?.isActive) {
            this._getRenderer()?.advanceActivity?.();
            return this.triangleEngine.syncBatch();
        }
        return null;
    }

    getActiveInfo() {
        const mode = this.specialMode || SpecialEngineManager.MODES.STANDARD;
        switch (mode) {
            case SpecialEngineManager.MODES.WOLFRAM:
                return {mode, info: this.wolframEngine?.getInfo() ?? null};
            case SpecialEngineManager.MODES.TRIANGLE:
                return {mode, info: this.triangleEngine?.getInfo() ?? null};
            case SpecialEngineManager.MODES.HEXAGONAL:
                return {mode, info: this.hexEngine?.getInfo() ?? null};
            case SpecialEngineManager.MODES.LANGTON:
                return {mode, info: this.langtonEngine?.getInfo() ?? null};
            case SpecialEngineManager.MODES.GENERATIONS:
                return {mode, info: this.generationsEngine?.getInfo() ?? null};
            case SpecialEngineManager.MODES.CA3D:
                return {mode, info: this.ca3dEngine?.getInfo() ?? null};
            case SpecialEngineManager.MODES.LENIA:
                return {mode, info: this.leniaEngine?.getInfo() ?? null};
            case SpecialEngineManager.MODES.LENIA3D:
                return {mode, info: this.lenia3dEngine?.getInfo() ?? null};
            default:
                return {mode, info: null};
        }
    }

    /**
     * Proveedores de la UI para los modos 3D (el núcleo no importa de ui/).
     * @param {Object} providers
     * @param {() => ({w: number, h: number}|null)} providers.measureArea — área
     *   disponible para el canvas: el volumen se dibuja en ella, no en el grid 2D
     * @param {() => {radius: number, density: number}} providers.readSeed — siembra
     *   del panel 3D (Aleatorio en el modo 3D)
     * @param {() => string} providers.readCell — tipo de celda elegido (Cell3D)
     */
    configure3D({measureArea, readSeed, readCell}) {
        if (measureArea) this._measureArea = measureArea;
        if (readSeed) this._readSeed3D = readSeed;
        if (readCell) this._readCell3D = readCell;
    }

    /**
     * Proveedor de la UI para Lenia: radio del pincel suave en celdas.
     * @param {Object} providers
     * @param {() => number} providers.readBrush
     */
    configureLenia({readBrush}) {
        if (readBrush) this._readLeniaBrush = readBrush;
    }

    /**
     * Aviso a la UI de que falló el worker de Lenia 3D.
     * @param {Object} handlers
     * @param {(message: string) => void} handlers.onError
     */
    configureLenia3D({onError}) {
        this._onLenia3DError = onError;
    }

    // =========================================
    // ACTIVACIÓN / DESACTIVACIÓN
    // =========================================

    async activate(engineName) {
        if (this.specialMode === engineName && this._specialEngineLoaded) return;

        // Desactivar el motor anterior
        this.wolframEngine?.deactivate?.();
        this.rd2dEngine?.deactivate?.();
        this.triangleEngine?.deactivate?.();
        this.hexEngine?.deactivate?.();
        this.uwEngine?.deactivate?.();
        this.langtonEngine?.deactivate?.();
        this.wireworldEngine?.deactivate?.();
        this.generationsEngine?.deactivate?.();
        this.leniaEngine?.deactivate?.();
        this.lenia3dEngine?.deactivate?.();
        this.ca3dEngine?.deactivate?.();
        this._restoreOriginals();

        if (engineName === SpecialEngineManager.MODES.RD2D) {
            const {RD2DEngine} = await import('./rd2d-engine.js');
            this.rd2dEngine = new RD2DEngine(this._buildRD2DContext());
            this.specialMode = SpecialEngineManager.MODES.RD2D;

        } else if (engineName === SpecialEngineManager.MODES.WOLFRAM) {
            const {WolframEngine} = await import('./wolfram-engine.js');
            this.wolframEngine = new WolframEngine(this._buildWolframContext());
            this.specialMode = SpecialEngineManager.MODES.WOLFRAM;

        } else if (engineName === SpecialEngineManager.MODES.ULAM_WARBURTON) {
            const {UlamWarburtonEngine} = await import('./ulam-warburton-engine.js');
            this.uwEngine = new UlamWarburtonEngine(this._buildUWContext());
            this.specialMode = SpecialEngineManager.MODES.ULAM_WARBURTON;

        } else if (engineName === SpecialEngineManager.MODES.LANGTON) {
            const {LangtonEngine} = await import('./langton-engine.js');
            this.langtonEngine = new LangtonEngine(this._buildLangtonContext());
            this.specialMode = SpecialEngineManager.MODES.LANGTON;

        } else if (engineName === SpecialEngineManager.MODES.WIREWORLD) {
            const {WireWorldEngine} = await import('./wireworld-engine.js');
            this.wireworldEngine = new WireWorldEngine(this._buildWireworldContext());
            this.specialMode = SpecialEngineManager.MODES.WIREWORLD;

        } else if (engineName === SpecialEngineManager.MODES.GENERATIONS) {
            const {GenerationsEngine} = await import('./generations-engine.js');
            this.generationsEngine = new GenerationsEngine(this._buildGenerationsContext());
            this.specialMode = SpecialEngineManager.MODES.GENERATIONS;

        } else if (engineName === SpecialEngineManager.MODES.LENIA) {
            // El motor se arma en LeniaController.start() (mundo, regla y especie del panel)
            const {LeniaEngine} = await import('./lenia-engine.js');
            this.leniaEngine = new LeniaEngine(this._buildBaseContext(this._getAutomaton()));
            this.specialMode = SpecialEngineManager.MODES.LENIA;

        } else if (engineName === SpecialEngineManager.MODES.TRIANGLE) {
            const [
                {TriangleGridManager},
                {TriangleEngine},
                {TriangleRenderer},
                {TriangleWebGL2Renderer}
            ] = await Promise.all([
                import('../triangle-grid-manager.js'),
                import('../engines/triangle-engine.js'),
                import('../../rendering/triangle-renderer.js'),
                import('../../rendering/triangle-webgl2-renderer.js')
            ]);

            const currentRenderer = this._getRenderer();
            currentRenderer?._destroyGridOverlay?.();
            this._originalRenderer = currentRenderer;
            this._originalCore = this._getCore();

            this.triangleEngine = new TriangleEngine(this._buildTriangleContext());

            const canvas = document.getElementById('canvas');
            const container = document.getElementById('canvas-container');
            const ctx = canvas.getContext('2d');
            if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);

            const useWebGL2 = this._detectWebGL2Support();

            const currentCs = this._getCellSize();
            const fittedCellSize = Math.max(
                AppConfig.GRID.MIN_CELL_SIZE,
                Math.min(AppConfig.GRID.MAX_CELL_SIZE, currentCs)
            );

            const prevRenderer = this._getRenderer();
            const showActivityEffect = prevRenderer?.getConfig('showActivityEffect') ?? true;
            // Colores de la paleta activa (panel "Efectos"), compartida por todos los modos
            const {alive: colorAlive, born: colorBorn, dying: colorDying, dead: colorDead} = getActivePalette();

            const rendererOptions = {
                canvas, container,
                cellSize: fittedCellSize,
                showGrid: prevRenderer?.getConfig('showGrid') ?? false,
                showActivityEffect,
                colorAlive,
                colorDead,
                colorGrid: 'rgba(255,255,255,0.1)',
                colorBorn,
                colorDying
            };

            const newRenderer = useWebGL2
                ? new TriangleWebGL2Renderer(rendererOptions)
                : new TriangleRenderer(rendererOptions);

            this._setRenderer(newRenderer);
            this.specialMode = SpecialEngineManager.MODES.TRIANGLE;

            const automaton = this._getAutomaton();
            automaton.cellSize = fittedCellSize;
            const cellSizeSlider = document.getElementById('cellSize');
            if (cellSizeSlider) {
                cellSizeSlider.value = fittedCellSize;
                const cellSizeDisplay = document.getElementById('cellSizeValue');
                if (cellSizeDisplay) cellSizeDisplay.textContent = `${fittedCellSize}px`;
            }

        } else if (engineName === SpecialEngineManager.MODES.HEXAGONAL) {
            const [
                {HexGridManager},
                {HexEngine},
                {HexRenderer}
            ] = await Promise.all([
                import('../hex-grid-manager.js'),
                import('../engines/hex-engine.js'),
                import('../../rendering/hex-renderer.js')
            ]);

            const currentRenderer = this._getRenderer();
            currentRenderer?._destroyGridOverlay?.();
            this._originalRenderer = currentRenderer;
            this._originalCore = this._getCore();

            const canvas = document.getElementById('canvas');
            const container = document.getElementById('canvas-container');
            const ctx2d = canvas.getContext('2d');
            if (ctx2d) ctx2d.clearRect(0, 0, canvas.width, canvas.height);

            const currentCs = this._getCellSize();
            const cs = Math.max(
                AppConfig.GRID.MIN_CELL_SIZE,
                Math.min(AppConfig.GRID.MAX_CELL_SIZE, currentCs)
            );

            const prevRenderer = this._getRenderer();
            const showActivityEffect = prevRenderer?.getConfig('showActivityEffect') ?? true;
            // Colores de la paleta activa (panel "Efectos"), compartida por todos los modos
            const {alive: colorAlive, born: colorBorn, dying: colorDying, dead: colorDead} = getActivePalette();

            const hexRenderer = new HexRenderer({
                canvas, container,
                cellSize: cs,
                showGrid: prevRenderer?.getConfig('showGrid') ?? false,
                showActivityEffect,
                colorAlive,
                colorDead,
                colorGrid: 'rgba(255,255,255,0.1)',
                colorBorn,
                colorDying
            });

            this._setRenderer(hexRenderer);
            this.specialMode = SpecialEngineManager.MODES.HEXAGONAL;
            this.hexEngine = new HexEngine(this._buildHexContext());

            const automaton2 = this._getAutomaton();
            automaton2.cellSize = cs;
            const cellSizeSlider2 = document.getElementById('cellSize');
            if (cellSizeSlider2) {
                cellSizeSlider2.value = cs;
                const cellSizeDisplay2 = document.getElementById('cellSizeValue');
                if (cellSizeDisplay2) cellSizeDisplay2.textContent = `${cs}px`;
            }

        } else if (engineName === SpecialEngineManager.MODES.CA3D) {
            const [
                engine,
                {VolumeWebGL2Renderer}
            ] = await Promise.all([
                this._create3DEngine(this._readCell3D()),
                import('../../rendering/volume-webgl2-renderer.js')
            ]);
            // La cosmética del panel "Efectos" (paleta activa) sigue valiendo en 3D
            const palette = getActivePalette();
            this._useVolumeRenderer(VolumeWebGL2Renderer, {
                // Borde de las celdas: opción propia del modo 3D (apagada por defecto), no
                // la grilla 2D; CA3DController la aplica desde su panel
                showGrid: false,
                showActivityEffect: this._getRenderer()?.getConfig?.('showActivityEffect') ?? true,
                colorAlive: palette.alive,
                colorBorn: palette.born,
                colorDying: palette.dying
            });
            this.ca3dEngine = engine;
            this.specialMode = SpecialEngineManager.MODES.CA3D;

        } else if (engineName === SpecialEngineManager.MODES.LENIA3D) {
            // El mundo se carga en Lenia3DController.start() (regla y especie del panel)
            const [
                {Lenia3DEngine},
                {Lenia3DRenderer}
            ] = await Promise.all([
                import('./lenia3d-engine.js'),
                import('../../rendering/lenia3d-renderer.js')
            ]);
            this._useVolumeRenderer(Lenia3DRenderer);
            const automaton = this._getAutomaton();
            this.lenia3dEngine = new Lenia3DEngine({
                onUpdate: (reply) => automaton.onEngineUpdate(reply),
                onError: (message) => this._onLenia3DError(message)
            });
            this.specialMode = SpecialEngineManager.MODES.LENIA3D;
        }

        this._specialEngineLoaded = true;
    }

    /** Motor del modo 3D para un tipo de celda (Cell3D), sin activar. */
    async _create3DEngine(cell) {
        if (cell === Cell3D.PYRAMID) {
            const {Pyramid3DEngine} = await import('./pyramid3d-engine.js');
            return new Pyramid3DEngine();
        }
        if (cell === Cell3D.RHOMBIC) {
            const {Rhombic3DEngine} = await import('./rhombic3d-engine.js');
            return new Rhombic3DEngine();
        }
        const {Automaton3DEngine} = await import('./automaton3d-engine.js');
        return new Automaton3DEngine();
    }

    /**
     * Cambia el tipo de celda con el modo 3D activo. El motor anterior sigue hasta que el
     * nuevo está cargado; el llamador activa el nuevo en el mismo turno.
     * @param {string} cell — Cell3D
     * @returns {Promise<boolean>} false si mientras cargaba se salió del modo o se eligió otra
     */
    async replace3DEngine(cell) {
        const previous = this.ca3dEngine;
        const engine = await this._create3DEngine(cell);
        if (!previous || this.ca3dEngine !== previous || this._readCell3D() !== cell) return false;
        previous.deactivate();
        this.ca3dEngine = engine;
        return true;
    }

    /**
     * Reemplaza el renderer del autómata por uno de volumen (modos 3D y Lenia 3D), que
     * dibuja en el área disponible. _restoreOriginals() lo destruye y repone el de antes.
     * @param {typeof import('../../rendering/volume-renderer-base.js').VolumeRendererBase} Renderer
     * @param {Object} [options] — los propios de esa clase
     */
    _useVolumeRenderer(Renderer, options = {}) {
        if (!Renderer.isSupported()) throw new Error('WebGL2 no disponible');

        const currentRenderer = this._getRenderer();
        currentRenderer?._destroyGridOverlay?.();
        this._originalRenderer = currentRenderer;
        this._originalCore = this._getCore();

        const canvas = document.getElementById('canvas');
        const ctx2d = canvas.getContext('2d');
        if (ctx2d) ctx2d.clearRect(0, 0, canvas.width, canvas.height);

        this._setRenderer(new Renderer({
            canvas,
            container: document.getElementById('canvas-container'),
            measureArea: this._measureArea,
            colorDead: getActivePalette().dead,
            ...options
        }));
        // Al volver (o pasar a otro modo) hay que liberar su contexto WebGL y su capa
        this._destroyRendererOnRestore = true;
    }

    // =========================================
    // DISPATCH DE GEOMETRÍA
    // Centraliza la lógica engine-específica que antes vivía en automaton.js,
    // de modo que agregar un motor con geometría propia no requiera tocar el
    // coordinador principal.
    // =========================================

    /**
     * Delega el resize al motor con geometría propia y sincroniza el estado
     * interno de cualquier motor que dependa de las dimensiones del grid.
     *
     * Debe llamarse DESPUÉS de actualizar automaton.gridWidth/gridHeight con los
     * valores reales del core, para que w y h sean las dimensiones definitivas.
     *
     * @param {number} w — ancho real post-resize
     * @param {number} h — alto real post-resize
     * @returns {{ handledRenderer: boolean }}
     *   handledRenderer: true si el motor ya ajustó su propio renderer
     *   (caller no debe llamar renderer.resize()).
     */
    onResize(w, h) {
        const M = SpecialEngineManager.MODES;
        let handledRenderer = false;

        if (this.specialMode === M.TRIANGLE && this.triangleEngine?.isActive) {
            this.triangleEngine.resize(w, h);
            handledRenderer = true;

        } else if (this._isVolumeActive()) {
            // El volumen no depende del grid 2D; el renderer sigue al área disponible
            handledRenderer = true;

        } else if (this.specialMode === M.HEXAGONAL && this.hexEngine?.isActive) {
            this.hexEngine.gridManager?.resize(w, h);
            this.hexEngine._newGrid = Array.from(
                {length: this.hexEngine.gridManager.width},
                () => new Uint8Array(this.hexEngine.gridManager.height)
            );
            // Notificar al HexRenderer las nuevas dimensiones del gridManager
            this._getRenderer().setGridManager?.(this.hexEngine.gridManager);
            handledRenderer = true;
        }

        // Motores con estado propio sobre el grid rectangular: lo siguen celda a celda
        const stateEngine = {
            [M.LANGTON]: this.langtonEngine,
            [M.WIREWORLD]: this.wireworldEngine,
            [M.GENERATIONS]: this.generationsEngine,
            [M.ULAM_WARBURTON]: this.uwEngine
        }[this.specialMode];
        if (stateEngine?.isActive) stateEngine.resize(w, h);

        // RD2D no tiene renderer propio pero necesita sincronizar sus dimensiones
        // internas independientemente de qué otro modo esté activo.
        if (this.specialMode === M.RD2D && this.rd2dEngine?.isActive) {
            this.rd2dEngine.gridWidth = w;
            this.rd2dEngine.gridHeight = h;
            this.rd2dEngine._initStateGrid();
            this.rd2dEngine.initialized = false;
        }

        return {handledRenderer};
    }

    /**
     * Retorna true si el modo activo usa su propio mecanismo de worker y el
     * worker estándar no debe activarse.
     * @returns {boolean}
     */
    usesOwnWorker() {
        return this.specialMode === SpecialEngineManager.MODES.TRIANGLE ||
            this.specialMode === SpecialEngineManager.MODES.HEXAGONAL ||
            this.specialMode === SpecialEngineManager.MODES.LENIA ||
            this.specialMode === SpecialEngineManager.MODES.LENIA3D ||
            this.specialMode === SpecialEngineManager.MODES.CA3D;
    }

    /**
     * Delega el cambio de tamaño de celda al motor con firma de renderer propia.
     * Triangle usa renderer.resize(gridWidth, newSize) en lugar de la firma
     * estándar de tres argumentos (gridWidth, gridHeight, newSize).
     *
     * @param {number} gridWidth
     * @param {number} gridHeight
     * @param {number} newSize
     * @returns {{ handled: boolean }}
     */
    onCellSizeChange(gridWidth, gridHeight, newSize) {
        if (this.specialMode === SpecialEngineManager.MODES.TRIANGLE && this.triangleEngine?.isActive) {
            this._getRenderer().resize(gridWidth, newSize);
            return {handled: true};
        }
        // 3D: el zoom es de la cámara (rueda), el de celdas no aplica
        if (this._isVolumeActive()) {
            return {handled: true};
        }
        return {handled: false};
    }

    /**
     * Traduce coordenadas de mouse a coordenadas de celda para motores con
     * geometría propia. Retorna null si el modo activo no requiere tratamiento
     * especial (el caller debe usar el path estándar).
     *
     * Triangle y Hex pasan clientX/clientY directamente al renderer en lugar
     * de envolver en un objeto tipo Event.
     *
     * @param {number} clientX
     * @param {number} clientY
     * @returns {Object|null} coords si handled, null si usar path estándar
     */
    getCellCoords(clientX, clientY) {
        const M = SpecialEngineManager.MODES;
        if (this.specialMode === M.TRIANGLE && this.triangleEngine?.isActive) {
            return this._getRenderer().getCellFromMouse(clientX, clientY);
        }
        if (this.specialMode === M.HEXAGONAL && this.hexEngine?.isActive) {
            return this._getRenderer().getCellFromMouse(clientX, clientY);
        }
        return null;
    }

    /**
     * Dibuja una celda en motores con geometría propia (Triangle, Hex).
     * Retorna handled: false si el modo activo usa el grid estándar.
     *
     * @param {Object} coords  — { q, r } para Triangle; { col, row } para Hex
     * @param {number} state
     * @returns {{ handled: boolean, changed: boolean, dirtyX: number, dirtyY: number, population: number|null }}
     */
    onDrawCell(coords, state) {
        const M = SpecialEngineManager.MODES;
        if (this.specialMode === M.TRIANGLE && this.triangleEngine?.isActive) {
            const changed = this.triangleEngine.gridManager.setCell(coords.q, coords.r, state);
            return {handled: true, changed: !!changed, dirtyX: coords.q, dirtyY: coords.r};
        }
        if (this.specialMode === M.HEXAGONAL && this.hexEngine?.isActive) {
            const changed = this.hexEngine.gridManager.setCell(coords.col, coords.row, state);
            return {handled: true, changed: !!changed, dirtyX: coords.col, dirtyY: coords.row};
        }
        // 3D: sin dibujo celda a celda (se siembra)
        if (this._isVolumeActive()) {
            return {handled: true, changed: false, dirtyX: 0, dirtyY: 0};
        }
        // Lenia: pincel suave (campana) del radio del panel; estado 0 borra
        if (this.specialMode === M.LENIA && this.leniaEngine?.isActive) {
            const changed = this.leniaEngine.paint(coords.x, coords.y, this._readLeniaBrush(), !state);
            return {handled: true, changed, dirtyX: coords.x, dirtyY: coords.y};
        }
        return {handled: false, changed: false, dirtyX: 0, dirtyY: 0};
    }

    /**
     * Población de los motores con grid propio (Triangle, Hex), o null si el modo
     * activo dibuja sobre el grid rectangular. O(N): una vez por lote de edición.
     * @returns {number|null}
     */
    getOwnGridPopulation() {
        const M = SpecialEngineManager.MODES;
        if (this.specialMode === M.TRIANGLE && this.triangleEngine?.isActive) {
            return this.triangleEngine.gridManager.countPopulation();
        }
        if (this.specialMode === M.HEXAGONAL && this.hexEngine?.isActive) {
            return this.hexEngine.gridManager.countPopulation();
        }
        if (this.specialMode === M.CA3D && this.ca3dEngine?.isActive) {
            return this.ca3dEngine.getPopulation();
        }
        if (this.specialMode === M.LENIA && this.leniaEngine?.isActive) {
            return this.leniaEngine.getPopulation();
        }
        return this.getAsyncEngine()?.getPopulation() ?? null;
    }

    /**
     * Hook de edición del path estándar (automaton.setCell): mantiene los
     * stateGrid de los motores multiestado que dibujan sobre el grid
     * rectangular en sincronía con grid[][].
     *
     * Sin este hook, el pincel crea celdas "fantasma" (grid=1 con stateGrid=0,
     * visibles pero inertes para las reglas) y el borrado deja celdas
     * invisibles activas (grid=0 con stateGrid>0, que siguen contando como
     * vecinas y reaparecen al siguiente paso).
     *
     * @param {number} x
     * @param {number} y
     * @param {number|boolean} state — truthy: celda viva; falsy: vacía
     */
    onCellSet(x, y, state) {
        const M = SpecialEngineManager.MODES;
        if (this.specialMode === M.RD2D && this.rd2dEngine?.isActive) {
            if (this.rd2dEngine.stateGrid?.[x]) {
                this.rd2dEngine.stateGrid[x][y] = state
                    ? (this.rd2dEngine._inferStateFromNeighbors(x, y) || 15)
                    : 0;
            }
        } else if (this.specialMode === M.GENERATIONS && this.generationsEngine?.isActive) {
            if (this.generationsEngine.stateGrid?.[x]) {
                this.generationsEngine.stateGrid[x][y] = state ? 1 : 0;
            }
        }
    }

    destroy() {
        this.wolframEngine?.deactivate?.();
        this.rd2dEngine?.deactivate?.();
        this.triangleEngine?.deactivate?.();
        this.hexEngine?.deactivate?.();
        this.uwEngine?.deactivate?.();
        this.langtonEngine?.deactivate?.();
        this.wireworldEngine?.deactivate?.();
        this.generationsEngine?.deactivate?.();
        this.leniaEngine?.deactivate?.();
        this.lenia3dEngine?.deactivate?.();
        this.ca3dEngine?.deactivate?.();

        this.wolframEngine = null;
        this.rd2dEngine = null;
        this.triangleEngine = null;
        this.hexEngine = null;
        this.uwEngine = null;
        this.langtonEngine = null;
        this.wireworldEngine = null;
        this.generationsEngine = null;
        this.leniaEngine = null;
        this.lenia3dEngine = null;
        this.ca3dEngine = null;
        this._originalRenderer = null;
        this._originalCore = null;
        this._getRenderer = null;
        this._setRenderer = null;
        this._getCore = null;
        this._setCore = null;
    }

    // =========================================
    // OPERACIONES BATCH
    // =========================================

    clearActiveEngine() {
        switch (this.specialMode) {
            case SpecialEngineManager.MODES.WOLFRAM:
                this.wolframEngine?.reset();
                this.wolframEngine?._initializeSeed?.();
                return true;
            case SpecialEngineManager.MODES.RD2D:
                this.rd2dEngine?.reset();
                return true;
            case SpecialEngineManager.MODES.TRIANGLE:
                if (this.triangleEngine?.gridManager) {
                    for (let q = 0; q < this.triangleEngine.gridManager.width; q++) {
                        this.triangleEngine.gridManager.grid[q].fill(0);
                    }
                }
                this.triangleEngine?.reset?.();
                return true;
            case SpecialEngineManager.MODES.HEXAGONAL:
                this.hexEngine?.gridManager?.clear();
                return true;
            case SpecialEngineManager.MODES.LANGTON:
                this.langtonEngine?.reset();
                return true;
            case SpecialEngineManager.MODES.WIREWORLD:
                this.wireworldEngine?.reset();
                return true;
            case SpecialEngineManager.MODES.GENERATIONS:
                this.generationsEngine?.reset();
                return true;
            case SpecialEngineManager.MODES.LENIA:
                this.leniaEngine?.clear();
                return true;
            case SpecialEngineManager.MODES.LENIA3D:
                this.lenia3dEngine?.clear();
                return true;
            case SpecialEngineManager.MODES.CA3D:
                this.ca3dEngine?.clear();
                return true;
            default:
                return false;
        }
    }

    randomizeActiveEngine(density) {
        if (this.specialMode === SpecialEngineManager.MODES.TRIANGLE && this.triangleEngine?.gridManager) {
            const {width, height} = this.triangleEngine.gridManager;
            for (let q = 0; q < width; q++) {
                for (let r = 0; r < height; r++) {
                    this.triangleEngine.gridManager.grid[q][r] = Math.random() < density ? 1 : 0;
                }
            }
            return {
                handled: true,
                population: this.triangleEngine.gridManager.countPopulation(),
                resetLimit: false
            };
        }
        if (this.specialMode === SpecialEngineManager.MODES.HEXAGONAL && this.hexEngine?.gridManager) {
            const {width, height} = this.hexEngine.gridManager;
            const grid = this.hexEngine.gridManager.grid;
            for (let c = 0; c < width; c++) {
                for (let r = 0; r < height; r++) {
                    grid[c][r] = Math.random() < density ? 1 : 0;
                }
            }
            return {
                handled: true,
                population: this.hexEngine.gridManager.countPopulation(),
                resetLimit: false
            };
        }
        if (this.specialMode === SpecialEngineManager.MODES.ULAM_WARBURTON && this.uwEngine?.isActive) {
            this.uwEngine.randomize(density);
            return {handled: true, population: null, resetLimit: true};
        }
        if (this.specialMode === SpecialEngineManager.MODES.LANGTON && this.langtonEngine?.isActive) {
            const population = this.langtonEngine.randomize(density);
            return {handled: true, population, resetLimit: false};
        }
        if (this.specialMode === SpecialEngineManager.MODES.WIREWORLD && this.wireworldEngine?.isActive) {
            this.wireworldEngine.randomize(density);
            return {handled: true, population: null, resetLimit: false};
        }
        if (this.specialMode === SpecialEngineManager.MODES.GENERATIONS && this.generationsEngine?.isActive) {
            this.generationsEngine.randomize(density);
            return {handled: true, population: null, resetLimit: false};
        }
        // Lenia: sopa de valores continuos en el cuadrado central (como el original)
        if (this.specialMode === SpecialEngineManager.MODES.LENIA && this.leniaEngine?.isActive) {
            this.leniaEngine.randomize(density);
            return {handled: true, population: this.leniaEngine.getPopulation(), resetLimit: true};
        }
        // Lenia 3D: sopa en una esfera central según la regla; la masa llega con la respuesta
        if (this.getAsyncEngine()) {
            this.lenia3dEngine.randomize();
            return {handled: true, population: null, resetLimit: true};
        }
        // 3D: la siembra de la regla (caja central con radio y densidad del panel 3D);
        // la densidad global apunta a llenar el plano, no a una semilla en el volumen
        if (this.specialMode === SpecialEngineManager.MODES.CA3D && this.ca3dEngine?.isActive) {
            this.ca3dEngine.reseed(this._readSeed3D());
            return {handled: true, population: this.ca3dEngine.getPopulation(), resetLimit: true};
        }
        return {handled: false};
    }

    resetAllEngines() {
        this.wolframEngine?.reset?.();
        this.rd2dEngine?.reset?.();
        this.uwEngine?.reset?.();
        this.langtonEngine?.reset?.();
        this.wireworldEngine?.reset?.();
        this.generationsEngine?.reset?.();
    }

    resetActiveEngine() {
        switch (this.specialMode) {
            case SpecialEngineManager.MODES.WOLFRAM:
                this.wolframEngine?.reset?.();
                break;
            case SpecialEngineManager.MODES.RD2D:
                this.rd2dEngine?.reset?.();
                break;
        }
    }

    // =========================================
    // CONTEXTOS
    // =========================================

    /** Construye un contexto base con propiedades compartidas por todos los engines. */
    _buildBaseContext(automaton) {
        const self = this;
        return {
            get grid() {
                return automaton.grid;
            },
            get gridWidth() {
                return self._getGridWidth();
            },
            get gridHeight() {
                return self._getGridHeight();
            },
            get renderer() {
                return self._getRenderer();
            },
            get wrapEdges() {
                return automaton.wrapEdges;
            },
            get wrapMode() {
                return automaton.wrapMode;
            }
        };
    }

    _buildWolframContext() {
        const automaton = this._getAutomaton();
        const base = this._buildBaseContext(automaton);
        return Object.assign(Object.create(base), {
            get generation() {
                return automaton.generation;
            },
            set generation(v) {
                automaton.generation = v;
            },
            _markAllDirty() {
                automaton._markAllDirty();
            },
            setCell(x, y, s, m) {
                return automaton.setCell(x, y, s, m);
            }
        });
    }

    _buildRD2DContext() {
        return this._buildBaseContext(this._getAutomaton());
    }

    _buildTriangleContext() {
        const self = this;
        const automaton = this._getAutomaton();
        const base = this._buildBaseContext(automaton);
        return Object.assign(Object.create(base), {
            get cellSize() {
                return self._getCellSize();
            },
            render() {
                return automaton.render();
            }
        });
    }

    _buildUWContext() {
        const automaton = this._getAutomaton();
        const base = this._buildBaseContext(automaton);
        return Object.assign(Object.create(base), {
            _markAllDirty() {
                automaton._markAllDirty();
            }
        });
    }

    _buildLangtonContext() {
        return this._buildBaseContext(this._getAutomaton());
    }

    _buildWireworldContext() {
        return this._buildBaseContext(this._getAutomaton());
    }

    _buildGenerationsContext() {
        return this._buildBaseContext(this._getAutomaton());
    }

    _buildHexContext() {
        const self = this;
        const automaton = this._getAutomaton();
        const base = this._buildBaseContext(automaton);
        return Object.assign(Object.create(base), {
            get cellSize() {
                return self._getCellSize();
            },
            render() {
                return automaton.render();
            }
        });
    }

    // =========================================
    // DESACTIVACIÓN DE MODOS CON RENDERER PROPIO
    // =========================================

    /**
     * Desactiva el modo triangular y restaura renderer/core originales.
     */
    deactivateTriangle() {
        if (this.triangleEngine) {
            this.triangleEngine.clear?.();
            this.triangleEngine.deactivate();
            this.triangleEngine = null;
        }
        if (this._originalRenderer) {
            const oldRenderer = this._getRenderer();
            this._setRenderer(this._originalRenderer);
            this._originalRenderer = null;
            oldRenderer?.destroy?.();
            this._getAutomaton()._resizeRenderer();
        }
        if (this._originalCore) {
            this._setCore(this._originalCore);
            this._originalCore = null;
        }
    }

    /**
     * Desactiva el modo 3D y restaura renderer/core originales.
     */
    deactivateCA3D() {
        // Se llama al cambiar a cualquier modo: sin motor 3D no hay nada que restaurar
        if (!this.ca3dEngine) return;
        this.ca3dEngine.deactivate();
        this.ca3dEngine = null;
        this._restoreOriginals();
        this._getAutomaton()._resizeRenderer();
    }

    /**
     * Desactiva Lenia 3D: termina su worker y restaura renderer/core originales.
     */
    deactivateLenia3D() {
        if (!this.lenia3dEngine) return;
        this.lenia3dEngine.deactivate();
        this.lenia3dEngine = null;
        this._restoreOriginals();
        this._getAutomaton()._resizeRenderer();
    }

    /**
     * Desactiva el modo hexagonal y restaura renderer/core originales.
     */
    deactivateHex() {
        if (this.hexEngine) {
            this.hexEngine.deactivate();
            this.hexEngine = null;
        }
        if (this._originalRenderer) {
            const oldRenderer = this._getRenderer();
            this._setRenderer(this._originalRenderer);
            this._originalRenderer = null;
            oldRenderer?.destroy?.();
            this._getAutomaton()._resizeRenderer();
        }
        if (this._originalCore) {
            this._setCore(this._originalCore);
            this._originalCore = null;
        }
    }

    // =========================================
    // UTILIDADES PRIVADAS
    // =========================================

    /** Modo activo con volumen propio (3D, Lenia 3D): sin grid, zoom ni dibujo 2D. */
    _isVolumeActive() {
        return (this.specialMode === SpecialEngineManager.MODES.CA3D && !!this.ca3dEngine?.isActive) ||
            !!this.getAsyncEngine();
    }

    _restoreOriginals() {
        if (this._originalRenderer) {
            const replaced = this._getRenderer();
            this._setRenderer(this._originalRenderer);
            this._originalRenderer = null;
            if (this._destroyRendererOnRestore && replaced !== this._getRenderer()) replaced?.destroy?.();
        }
        this._destroyRendererOnRestore = false;
        if (this._originalCore) {
            this._setCore(this._originalCore);
            this._originalCore = null;
        }
    }

    _detectWebGL2Support() {
        try {
            const canvas = document.createElement('canvas');
            const gl = canvas.getContext('webgl2');
            if (!gl) return false;
            return typeof gl.createVertexArray === 'function' &&
                typeof gl.drawArraysInstanced === 'function';
        } catch (e) {
            return false;
        }
    }
}

export {SpecialEngineManager};