import {t} from './i18n.js';
import {AppConfig} from '../utils/config.js';
import {eventBus, Events} from '../infrastructure/event-bus.js';
import {SpecialEngineManager} from '../core/engines/special-engine-manager.js';
import {
    decodeLeniaCells, formatLeniaRule, LeniaRuleError, normalizeParams, parseLeniaRule, worldSizeFor
} from '../config/lenia-rules.js';
import {measureCanvasArea} from './grid-fit.js';

/** Lados de mundo elegibles (potencias de 2: la FFT lo exige). '' = Auto. */
const WORLD_SIZES = [64, 128, 256, 512, 1024];
/** Mundo mínimo en Auto: con menos, las especies chicas cruzan el borde toroidal enseguida. */
const AUTO_MIN_SIZE = 128;
const SPECIES_URL = 'assets/lenia-species.json';
/** Especie inicial: Orbium, la de la figura del artículo de Chan. */
const DEFAULT_SPECIES = 'O2u';

/**
 * LeniaController — Panel del modo Lenia.
 *
 * Responsabilidad: especie, regla (R, T, b, m, s, kn, gn), tamaño del mundo,
 * pincel y siembra; los aplica al motor. La activación y la exclusión con los
 * demás modos son de SpecialModeController, que llama a start() una vez
 * cargado el motor.
 *
 * El mundo es n × n con n potencia de 2: al activar se redimensiona el grid de
 * la app a n × n (y el zoom para que entre en pantalla), y al salir se restaura
 * el tamaño anterior.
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

        const sizeSelect = $('leniaSize');
        if (sizeSelect) {
            const auto = new Option(t('lenia.size.auto'), '');
            auto.dataset.i18n = 'lenia.size.auto';
            sizeSelect.replaceChildren(auto, ...WORLD_SIZES.map(s => new Option(`${s}²`, String(s))));
        }

        const speciesSelect = $('leniaSpecies');
        this._on(speciesSelect, 'change', () => {
            const sp = this._selectedSpecies();
            if (!sp) return;
            this._setRuleField(normalizeParams(sp.params));
            if (this._isActive()) this._loadSpecies(sp);
        });

        const ruleInput = $('leniaRule');
        this._on($('applyLeniaRuleBtn'), 'click', () => this._applyRule());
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

    /** Mensaje traducido de un error de regla. */
    ruleErrorMessage(error) {
        return error instanceof LeniaRuleError
            ? t(`lenia.error.${error.code}`, error.params)
            : String(error?.message ?? error);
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
        const n = this._worldSize(params, cells);

        const a = this.automaton;
        this._savedGrid = {width: a.gridWidth, height: a.gridHeight, cellSize: a.cellSize};
        this._setWorld(n);
        a.leniaEngine.activate({size: n, params});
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

    _selectedSpecies() {
        const value = document.getElementById('leniaSpecies')?.value;
        return value ? this._species?.[Number(value)] ?? null : null;
    }

    _density() {
        return parseInt(document.getElementById('randomPercentage')?.value ?? 50, 10) / 100;
    }

    /** Lado elegido, o en Auto el que da aire a la especie (o al núcleo). */
    _worldSize(params, cells) {
        const chosen = parseInt(document.getElementById('leniaSize')?.value, 10);
        if (WORLD_SIZES.includes(chosen)) return chosen;
        return worldSizeFor(cells ?? {w: 0, h: 0}, params.R, {min: AUTO_MIN_SIZE, max: 1024});
    }

    /** Grid de la app a n × n y zoom para que el mundo entre en pantalla. */
    _setWorld(n) {
        const a = this.automaton;
        if (a.gridWidth !== n || a.gridHeight !== n) a.resizeGrid(n, n);
        const area = measureCanvasArea();
        if (!area) return;
        const {MIN_CELL_SIZE, MAX_CELL_SIZE} = AppConfig.GRID;
        const size = Math.max(MIN_CELL_SIZE, Math.min(MAX_CELL_SIZE, Math.floor(Math.min(area.w, area.h) / n)));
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
        const n = this._worldSize(params, decodeLeniaCells(sp.cells));
        if (!this._fits(params, n)) return;
        this._stop();
        if (n !== engine.n) {
            this._setWorld(n);
            engine.params = params;
            engine.resize(n);
        }
        this._placeSpecies(sp);
    }

    /** Coloca la especie centrada en un mundo vacío, con su regla. */
    _placeSpecies(sp) {
        const engine = this.automaton.leniaEngine;
        const params = normalizeParams(sp.params);
        if (!this._fits(params, engine.n)) return;
        this._stop();
        engine.setParams(params);
        engine.place(decodeLeniaCells(sp.cells));
        this._afterEdit();
        this._onUpdateHeader();
    }

    /** El núcleo (2R+1) entra en un mundo de lado n; si no, avisa. */
    _fits(params, n) {
        if (2 * params.R + 1 <= n) return true;
        this._onShowNotification(t('lenia.error.world', {size: n}), 'warning', 3000);
        return false;
    }

    /** Regla escrita: se aplica en caliente sobre el estado actual. */
    _applyRule() {
        let params;
        try {
            params = this.readRule();
        } catch (e) {
            this._onShowNotification(t('notif.rule.error', {message: this.ruleErrorMessage(e)}), 'warning', 3000);
            return;
        }
        this._setRuleField(params);
        if (!this._isActive()) return;
        const engine = this.automaton.leniaEngine;
        if (!this._fits(params, engine.n)) return;
        engine.setParams(params);
        this.automaton.render();
        this._onUpdateHeader();
        this._onShowNotification(t('notif.lenia.rule', {rule: formatLeniaRule(params)}), 'info', 1500);
    }

    /** Tamaño elegido: mundo nuevo con la regla actual y la especie (o una sopa). */
    _resizeWorld() {
        const engine = this.automaton.leniaEngine;
        const sp = this._selectedSpecies();
        const n = this._worldSize(engine.params, sp ? decodeLeniaCells(sp.cells) : null);
        if (n === engine.n || !this._fits(engine.params, n)) return;
        this._stop();
        this._setWorld(n);
        engine.resize(n);
        if (sp) this._placeSpecies(sp);
        else this.automaton.randomize(this._density());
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
