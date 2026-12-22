import {t} from './i18n.js';
import {AppConfig} from '../utils/config.js';
import {eventBus, Events} from '../infrastructure/event-bus.js';
import {SpecialEngineManager} from '../core/engines/special-engine-manager.js';
import {
    aspectShiftFor,
    decodeLeniaCells,
    formatLeniaRule,
    formatWorld,
    LeniaRuleError,
    normalizeParams,
    parseLeniaRule,
    worldDims,
    worldFor
} from '../config/lenia-rules.js';
import {measureCanvasArea} from './grid-fit.js';
import {WrapMode} from '../core/neighborhood-calculator.js';
import {patternLoader} from '../config/pattern-loader.js';
import {randomLeniaRule} from '../config/random-rules.js';

/**
 * Lado mayor de los mundos elegibles (potencias de 2: la FFT lo exige); el menor
 * sale de la proporción de la pantalla. '' = Auto.
 */
const WORLD_SIZES = [64, 128, 256, 512, 1024];
/** Lado menor mínimo en Auto: con menos, las especies chicas cruzan el borde toroidal enseguida. */
const AUTO_MIN_SIZE = 128;
/** Proporción más alargada del mundo: 2^2 = 4:1 (o 1:4). */
const MAX_ASPECT_SHIFT = 2;
const SPECIES_URL = 'assets/lenia-species.json';
/** Categoría de las especies en la barra de patrones (solo visibles en Lenia). */
export const LENIA_PATTERN_CATEGORY = 'lenia';
/** Color de las miniaturas de la barra: el valor de cada celda es la opacidad. */
const THUMB_COLOR = '#22d3ee';
/** Especie inicial: Orbium, la de la figura del artículo de Chan. */
const DEFAULT_SPECIES = 'O2u';

/** Mensaje traducido de un error de regla (lo comparte el panel 3D). */
export function leniaRuleMessage(error) {
    return error instanceof LeniaRuleError
        ? t(`lenia.error.${error.code}`, error.params)
        : String(error?.message ?? error);
}

/**
 * LeniaController — Panel del modo Lenia.
 *
 * Responsabilidad: especie, regla (R, T, b, m, s, kn, gn), tamaño del mundo,
 * pincel y siembra; los aplica al motor. La activación y la exclusión con los
 * demás modos son de SpecialModeController, que llama a start() una vez
 * cargado el motor.
 *
 * El mundo parte de un tamaño de FFT con lados potencia de 2 y la proporción
 * (1:1, 2:1, 4:1 o vertical) más cercana al área del canvas. Los bordes salen
 * del selector Bordes de la app (Vecindad): en un eje con wrap el mundo mide lo
 * que la FFT; en uno sin wrap mide R menos (la franja de ceros que separa los
 * bordes), así la FFT cuesta lo mismo. Al activar se redimensiona el grid de la
 * app al mundo (y el zoom para que llene la pantalla); al salir se restaura.
 *
 * Especies: assets/lenia-species.json (selección de Chakazul/Lenia, MIT), que
 * se descarga la primera vez que se activa el modo.
 */
class LeniaController {
    /**
     * @param {Object} options
     * @param {CellularAutomaton} options.automaton
     * @param {Function} options.onUpdateHeader     — () => void
     * @param {Function} options.onShowNotification — (msg, type, duration) => void
     */
    constructor({automaton, onUpdateHeader, onShowNotification}) {
        this.automaton = automaton;
        this._onUpdateHeader = onUpdateHeader;
        this._onShowNotification = onShowNotification;
        this._cleanups = [];
        this._species = null;        // [{group, code, name, params, cells}]
        this._loading = null;        // promesa de la descarga
        this._savedGrid = null;      // {width, height, cellSize} antes de entrar al modo

        automaton._engineManager.configureLenia({readBrush: () => this.readBrush()});
    }

    bindEvents() {
        const $ = (id) => document.getElementById(id);

        // Clic en el canvas con una especie de la barra de patrones seleccionada
        this._cleanups.push(eventBus.on(Events.LENIA_PLACE_REQUESTED, (req) => this._placeFromBar(req)));
        // Selector Bordes (toroidal, cilíndrico, plano): el mundo cambia conservando lo que hay
        this._cleanups.push(eventBus.on(Events.AUTOMATON_WRAP_CHANGED, () => this._applyWrap()));

        const sizeSelect = $('leniaSize');
        if (sizeSelect) {
            const auto = new Option(t('lenia.size.auto'), '');
            auto.dataset.i18n = 'lenia.size.auto';
            sizeSelect.replaceChildren(auto, ...WORLD_SIZES.map(s => new Option(`${s}²`, String(s))));
        }
        this._refreshSizeOptions();

        const speciesSelect = $('leniaSpecies');
        this._on(speciesSelect, 'change', () => {
            const sp = this._selectedSpecies();
            if (!sp) return;
            this._setRuleField(normalizeParams(sp.params));
            if (this._isActive()) this._loadSpecies(sp);
        });

        const ruleInput = $('leniaRule');
        this._on($('applyLeniaRuleBtn'), 'click', () => this._applyRule());
        this._on($('randomLeniaRuleBtn'), 'click', () => this._applyRandomRule());
        this._on(ruleInput, 'keydown', (e) => {
            if (e.key === 'Enter') this._applyRule();
        });
        // Editar la regla a mano deja de corresponder a una especie
        this._on(ruleInput, 'input', () => {
            if (speciesSelect) speciesSelect.value = '';
        });

        this._on(sizeSelect, 'change', () => {
            if (this._isActive()) this._resizeWorld();
        });

        const brush = $('leniaBrush');
        this._on(brush, 'input', () => this._text('leniaBrushValue', brush.value));

        this._on($('leniaPlaceBtn'), 'click', () => {
            const sp = this._selectedSpecies();
            if (!this._isActive()) return;
            if (sp) this._placeSpecies(sp);
            else this.automaton.randomize(this._density());
        });
        this._on($('leniaSoupBtn'), 'click', () => {
            if (this._isActive()) this.automaton.randomize(this._density());
        });
    }

    // =========================================
    // LECTURA DEL PANEL
    // =========================================

    /** Radio del pincel suave, en celdas. */
    readBrush() {
        return parseInt(document.getElementById('leniaBrush')?.value, 10) || 6;
    }

    /**
     * @returns {ReturnType<typeof parseLeniaRule>}
     * @throws {LeniaRuleError}
     */
    readRule() {
        return parseLeniaRule(document.getElementById('leniaRule')?.value ?? '');
    }

    /** Hay una especie elegida (si no, vale la regla escrita). */
    hasSpecies() {
        return this._selectedSpecies() !== null;
    }

    /** Mensaje traducido de un error de regla. */
    ruleErrorMessage(error) {
        return leniaRuleMessage(error);
    }

    // =========================================
    // CICLO DE VIDA
    // =========================================

    /**
     * Descarga las especies (la primera vez) y llena el selector.
     * @returns {Promise<void>}
     */
    async loadSpecies() {
        if (this._species) return;
        this._loading ??= fetch(SPECIES_URL)
            .then(r => {
                if (!r.ok) throw new Error(`HTTP ${r.status}`);
                return r.json();
            })
            .then(doc => {
                this._species = doc.groups.flatMap(g => g.species.map(s => ({...s, group: g.name})));
                this._fillSpeciesSelect(doc.groups);
                patternLoader.addPatterns(this._speciesPatterns());
            })
            .catch(e => {
                this._loading = null;
                throw e;
            });
        await this._loading;
    }

    /**
     * Arma el mundo con la especie (o la regla escrita) del panel.
     * Llamado por SpecialModeController después de cargar el motor.
     * @throws {LeniaRuleError} regla escrita inválida
     */
    start() {
        const sp = this._selectedSpecies();
        const params = sp ? normalizeParams(sp.params) : this.readRule();
        const cells = sp ? decodeLeniaCells(sp.cells) : null;
        const a = this.automaton;
        this._savedGrid = {width: a.gridWidth, height: a.gridHeight, cellSize: a.cellSize};
        const world = this._world(params, cells);
        this._setWorld(world);
        a.leniaEngine.activate({...world, params});
        this._refreshSizeOptions();
        this._setRuleField(params);
        if (cells) a.leniaEngine.place(cells);
        else a.leniaEngine.randomize(this._density());
        a.generation = 0;
        a.renderer.resetActivity();
        a.updateStats(a.leniaEngine.getPopulation());
    }

    /**
     * Al salir del modo: el grid y el zoom vuelven a lo que tenían (el contenido
     * de Lenia no tiene equivalente binario). Después del deactivate del motor.
     */
    restoreGrid() {
        const saved = this._savedGrid;
        this._savedGrid = null;
        if (!saved) return;
        const a = this.automaton;
        if (a.cellSize !== saved.cellSize) {
            a.setCellSize(saved.cellSize);
            this._syncZoom(saved.cellSize);
        }
        if (a.gridWidth !== saved.width || a.gridHeight !== saved.height) {
            a.resizeGrid(saved.width, saved.height);
        }
    }

    destroy() {
        this._cleanups.forEach(fn => fn());
        this._cleanups = [];
        this.automaton = null;
    }

    // =========================================
    // PRIVADOS
    // =========================================

    _isActive() {
        return this.automaton.specialMode === SpecialEngineManager.MODES.LENIA &&
            !!this.automaton.leniaEngine?.isActive;
    }

    _fillSpeciesSelect(groups) {
        const select = document.getElementById('leniaSpecies');
        if (!select) return;
        const custom = new Option(t('lenia.species.custom'), '');
        custom.dataset.i18n = 'lenia.species.custom';
        let index = 0;
        const optgroups = groups.map(g => {
            const og = document.createElement('optgroup');
            og.label = g.name;
            og.append(...g.species.map(s => new Option(`${s.name} (${s.code})`, String(index++))));
            return og;
        });
        select.replaceChildren(...optgroups, custom);
        const def = this._species.findIndex(s => s.code === DEFAULT_SPECIES);
        select.value = String(Math.max(0, def));
        select.disabled = false;
    }

    /**
     * Las especies como patrones de la barra (categoría 'lenia'): matriz de
     * valores 0..1 por fila, que la barra rota y espeja como cualquier patrón.
     * Clave: 'lenia-<índice en el selector>'.
     */
    _speciesPatterns() {
        const out = {};
        this._species.forEach((sp, i) => {
            const {w, h, data} = decodeLeniaCells(sp.cells);
            const pattern = Array.from({length: h}, (_, y) => Array.from(data.subarray(y * w, (y + 1) * w)));
            const p = normalizeParams(sp.params);
            out[`lenia-${i}`] = {
                name: sp.name,
                description: `${sp.code} · ${sp.group} · ${formatLeniaRule(p)}`,
                category: LENIA_PATTERN_CATEGORY,
                rule: 'general',
                cellCount: data.reduce((count, v) => count + (v > 0 ? 1 : 0), 0),
                color: THUMB_COLOR,
                pattern,
                leniaIndex: i,
            };
        });
        return out;
    }

    /**
     * Coloca la especie de la barra en (x, y), tal como se ve (rotada/espejada),
     * sin vaciar el mundo. Si su regla es otra, el mundo pasa a la de la especie.
     * @param {{key: string, pattern: number[][], x: number, y: number}} req
     */
    _placeFromBar({key, pattern, x, y}) {
        const index = patternLoader.PATTERNS[key]?.leniaIndex;
        const sp = this._species?.[index];
        if (!sp || !this._isActive()) return;
        const engine = this.automaton.leniaEngine;
        const params = normalizeParams(sp.params);
        if (!this._fits(params, engine)) return;

        const rule = formatLeniaRule(params);
        if (rule !== formatLeniaRule(engine.params)) {
            engine.setParams(params);
            this._refreshSizeOptions();
            this._onShowNotification(t('notif.lenia.rule', {rule}), 'info', 1500);
        }
        const select = document.getElementById('leniaSpecies');
        if (select) select.value = String(index);
        this._setRuleField(params);

        const h = pattern.length, w = pattern[0].length;
        const data = new Float64Array(w * h);
        pattern.forEach((row, r) => row.forEach((v, c) => (data[r * w + c] = v)));
        engine.place({w, h, data}, {cx: x, cy: y, clearFirst: false});

        const a = this.automaton;
        a.updateStats(engine.getPopulation());
        a.render();
        this._onUpdateHeader();
    }

    _selectedSpecies() {
        const value = document.getElementById('leniaSpecies')?.value;
        return value ? this._species?.[Number(value)] ?? null : null;
    }

    _density() {
        return parseInt(document.getElementById('randomPercentage')?.value ?? 50, 10) / 100;
    }

    /** Proporción del mundo según el área del canvas (2^shift:1). */
    _aspectShift() {
        return aspectShiftFor(measureCanvasArea(), MAX_ASPECT_SHIFT);
    }

    /**
     * Textos del selector de tamaño: el mundo que daría cada opción con la proporción,
     * los bordes y el R actuales ("256 × 128", o "243 × 115" plano con R=13), y
     * deshabilitadas las que no tienen lugar para el núcleo.
     */
    _refreshSizeOptions() {
        const select = document.getElementById('leniaSize');
        if (!select) return;
        const shift = this._aspectShift();
        let R = this.automaton.leniaEngine?.params?.R;
        if (R === undefined) {
            try {
                R = this.readRule().R;
            } catch {
                R = 0;
            }
        }
        for (const option of select.options) {
            if (!option.value) continue;
            const fft = this._fftDims(Number(option.value), shift);
            option.textContent = formatWorld(this._visible(fft, R));
            // El núcleo no entra: la opción queda visible pero no se puede elegir
            option.disabled = 2 * R + 1 > Math.min(fft.width, fft.height);
        }
    }

    /** Bordes del selector de la app por eje: X une izquierda y derecha, Y arriba y abajo. */
    _wrap() {
        const mode = this.automaton.wrapMode;
        return {
            wrapX: mode === WrapMode.BOTH || mode === WrapMode.HORIZONTAL,
            wrapY: mode === WrapMode.BOTH || mode === WrapMode.VERTICAL,
        };
    }

    /**
     * Mundo sobre una FFT de tamaño fft: en los ejes sin wrap, R menos. No baja del
     * mínimo del grid de la app (el motor agranda la FFT de ese eje si hace falta).
     */
    _visible(fft, R) {
        const {wrapX, wrapY} = this._wrap();
        const {MIN_CELLS} = AppConfig.GRID;
        return {
            width: wrapX ? fft.width : Math.max(MIN_CELLS, fft.width - R),
            height: wrapY ? fft.height : Math.max(MIN_CELLS, fft.height - R),
            wrapX, wrapY, fft,
        };
    }

    /** Mundo para la regla (y la especie, en Auto) con los bordes actuales. */
    _world(params, cells) {
        return this._visible(this._worldDims(params, cells), params.R);
    }

    /** ¿El motor ya tiene ese mundo? */
    _isSameWorld(engine, world) {
        return engine.width === world.width && engine.height === world.height &&
            engine.wrapX === world.wrapX && engine.wrapY === world.wrapY;
    }

    /** worldDims, menos alargado si el lado menor quedaría bajo el mínimo del grid (64 × 16). */
    _fftDims(long, shift) {
        let dims = worldDims(long, shift);
        while (shift !== 0 && Math.min(dims.width, dims.height) < AppConfig.GRID.MIN_CELLS) {
            shift -= Math.sign(shift);
            dims = worldDims(long, shift);
        }
        return dims;
    }

    /** Tamaño de FFT elegido (lado mayor, con la proporción de la pantalla), o en Auto el que da aire a la especie. */
    _worldDims(params, cells) {
        const shift = this._aspectShift();
        const chosen = parseInt(document.getElementById('leniaSize')?.value, 10);
        if (WORLD_SIZES.includes(chosen)) return this._fftDims(chosen, shift);
        return worldFor(cells ?? {w: 0, h: 0}, params.R, {shift, min: AUTO_MIN_SIZE, max: 1024});
    }

    /**
     * Grid de la app al tamaño del mundo y zoom para que llene la pantalla. Con el
     * motor activo se llama después de su resize: el grid redibuja con sus columnas.
     */
    _setWorld({width, height}) {
        const a = this.automaton;
        if (a.gridWidth !== width || a.gridHeight !== height) a.resizeGrid(width, height);
        const area = measureCanvasArea();
        if (!area) return;
        const {MIN_CELL_SIZE, MAX_CELL_SIZE} = AppConfig.GRID;
        const fit = Math.floor(Math.min(area.w / width, area.h / height));
        const size = Math.max(MIN_CELL_SIZE, Math.min(MAX_CELL_SIZE, fit));
        if (size !== a.cellSize) a.setCellSize(size);
        this._syncZoom(size);
    }

    /** Slider de zoom del panel Configuración al valor dado. */
    _syncZoom(size) {
        const slider = document.getElementById('cellSize');
        if (slider) slider.value = String(size);
        this._text('cellSizeValue', `${size}px`);
    }

    /** Especie elegida en el modo activo: su regla y, si hace falta (Auto), otro mundo. */
    _loadSpecies(sp) {
        const params = normalizeParams(sp.params);
        const engine = this.automaton.leniaEngine;
        const world = this._world(params, decodeLeniaCells(sp.cells));
        if (!this._fits(params, world)) return;
        this._stop();
        if (!this._isSameWorld(engine, world)) {
            engine.resize(world.width, world.height, {...world, params});
            this._setWorld(world);
        }
        this._placeSpecies(sp);
    }

    /** Coloca la especie centrada en un mundo vacío, con su regla. */
    _placeSpecies(sp) {
        const engine = this.automaton.leniaEngine;
        const params = normalizeParams(sp.params);
        if (!this._fits(params, engine)) return;
        this._stop();
        engine.setParams(params);
        engine.place(decodeLeniaCells(sp.cells));
        this._afterEdit();
        this._refreshSizeOptions();
        this._onUpdateHeader();
    }

    /**
     * El núcleo (2R+1) entra en el mundo; si no, avisa. Un mundo por armar (de
     * _world) se mide por su FFT; el motor, por sus ejes con wrap (en los otros
     * la FFT se agranda sola).
     */
    _fits(params, world) {
        const ok = world.fft
            ? 2 * params.R + 1 <= Math.min(world.fft.width, world.fft.height)
            : world.fits(params.R);
        if (ok) return true;
        this._onShowNotification(t('lenia.error.world', {size: formatWorld(world.fft ?? world)}), 'warning', 3000);
        return false;
    }

    /**
     * Regla escrita: se aplica en caliente sobre el estado actual.
     * @returns {boolean} si el motor activo quedó con esa regla
     */
    _applyRule() {
        let params;
        try {
            params = this.readRule();
        } catch (e) {
            this._onShowNotification(t('notif.rule.error', {message: this.ruleErrorMessage(e)}), 'warning', 3000);
            return false;
        }
        this._setRuleField(params);
        if (!this._isActive()) return false;
        const engine = this.automaton.leniaEngine;
        if (!this._fits(params, engine)) return false;
        engine.setParams(params);
        this._refreshSizeOptions();
        this.automaton.render();
        this._onUpdateHeader();
        this._onShowNotification(t('notif.lenia.rule', {rule: formatLeniaRule(params)}), 'info', 1500);
        return true;
    }

    /**
     * "Aleatoria": anillos, μ y σ al azar con el R y el T actuales (así el núcleo sigue
     * entrando en el mundo), aplicada sobre una sopa nueva: con otra regla la criatura
     * que había casi nunca sobrevive, y la sopa es la forma de explorar una regla.
     */
    _applyRandomRule() {
        const engine = this._isActive() ? this.automaton.leniaEngine : null;
        const fallback = engine?.params ?? {R: 13, T: 10};
        let current;
        try {
            current = this.readRule();
            // R escrito sin aplicar que no entra en el mundo: el de la regla en uso
            if (engine && !engine.fits(current.R)) current = fallback;
        } catch {
            current = fallback;
        }
        const input = document.getElementById('leniaRule');
        if (input) input.value = randomLeniaRule(current);
        const speciesSelect = document.getElementById('leniaSpecies');
        if (speciesSelect) speciesSelect.value = '';
        if (this._applyRule()) this.automaton.randomize(this._density());
    }

    /** Tamaño elegido: mundo nuevo con la regla actual y la especie (o una sopa). */
    _resizeWorld() {
        const engine = this.automaton.leniaEngine;
        const sp = this._selectedSpecies();
        const world = this._world(engine.params, sp ? decodeLeniaCells(sp.cells) : null);
        if (this._isSameWorld(engine, world) || !this._fits(engine.params, world)) return;
        this._stop();
        engine.resize(world.width, world.height, world);
        this._setWorld(world);
        if (sp) this._placeSpecies(sp);
        else this.automaton.randomize(this._density());
        this._onUpdateHeader();
    }

    /**
     * Bordes cambiados en el selector de la app: mundo con los bordes nuevos (en un
     * eje cerrado, R más angosto) y lo que había, centrado; la simulación sigue.
     */
    _applyWrap() {
        if (!this._isActive()) return;
        const engine = this.automaton.leniaEngine;
        const sp = this._selectedSpecies();
        const world = this._world(engine.params, sp ? decodeLeniaCells(sp.cells) : null);
        this._refreshSizeOptions();
        if (this._isSameWorld(engine, world) || !this._fits(engine.params, world)) return;
        const a = this.automaton;
        const wasRunning = a.isRunning;
        engine.resize(world.width, world.height, {...world, keep: true});
        this._setWorld(world);
        // Cambiar el tamaño del grid detiene la simulación
        if (wasRunning && !a.isRunning) {
            a.start();
            eventBus.emit(Events.AUTOMATON_RUNNING_CHANGED, {isRunning: true});
        }
        a.updateStats(engine.getPopulation());
        a.render();
        this._onUpdateHeader();
    }

    /** Población y render tras sembrar o colocar desde el panel. */
    _afterEdit() {
        const a = this.automaton;
        a.generation = 0;
        a.renderer.resetActivity();
        a.updateStats(a.leniaEngine.getPopulation());
        a.render();
    }

    _stop() {
        if (!this.automaton.isRunning) return;
        this.automaton.stop();
        eventBus.emit(Events.AUTOMATON_RUNNING_CHANGED, {isRunning: false});
    }

    _setRuleField(params) {
        const input = document.getElementById('leniaRule');
        if (input) input.value = formatLeniaRule(params);
    }

    _text(id, text) {
        const el = document.getElementById(id);
        if (el) el.textContent = text;
    }

    _on(target, event, handler) {
        if (!target) return;
        target.addEventListener(event, handler);
        this._cleanups.push(() => target.removeEventListener(event, handler));
    }
}

export {LeniaController};
