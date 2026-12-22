import {t} from './i18n.js';
import {AppConfig} from '../utils/config.js';
import {eventBus, Events} from '../infrastructure/event-bus.js';
import {SpecialEngineManager} from '../core/engines/special-engine-manager.js';
import {decodeLeniaCells3D, formatLeniaRule, normalizeParams, parseLeniaRule} from '../config/lenia-rules.js';
import {randomLeniaRule} from '../config/random-rules.js';
import {leniaRuleMessage} from './lenia-controller.js';

const SPECIES_URL = 'assets/lenia3d-species.json';

/**
 * Lenia3DController — Panel de Lenia cuando Espacio es 3D.
 *
 * Responsabilidad: especie, regla, lado del cubo, siembra y vista (superficie o
 * niebla, umbral, densidad, corte, seguir, autorrotar); los aplica al motor y al
 * renderer. La activación y la exclusión con los demás modos son de
 * SpecialModeController, que llama a start() una vez cargado el motor.
 *
 * El motor calcula en un worker: las ediciones se envían y la masa, la generación y
 * el dibujo se actualizan cuando llega la respuesta (automaton.onEngineUpdate).
 *
 * Especies: assets/lenia3d-species.json (Chakazul/Lenia, MIT), que se descarga la
 * primera vez que se activa Lenia en 3D.
 */
class Lenia3DController {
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
        this._species = null;   // [{code, name, params, cells}]
        this._loading = null;   // promesa de la descarga

        automaton._engineManager.configureLenia3D({
            onError: (message) => {
                console.error('Lenia 3D:', message);
                this._stop();
                this._onShowNotification(t('notif.lenia3d.worker', {message}), 'warning', 3000);
            }
        });
    }

    bindEvents() {
        const $ = (id) => document.getElementById(id);

        const sizeSelect = $('lenia3dSize');
        if (sizeSelect) {
            const {SIZES, DEFAULT_SIZE} = AppConfig.LENIA3D;
            sizeSelect.replaceChildren(...SIZES.map(s => {
                const o = new Option(t(`lenia3d.size.${s}`), String(s));
                o.dataset.i18n = `lenia3d.size.${s}`;
                return o;
            }));
            sizeSelect.value = String(DEFAULT_SIZE);
        }

        const speciesSelect = $('lenia3dSpecies');
        this._on(speciesSelect, 'change', () => {
            const sp = this._selectedSpecies();
            if (!sp) return;
            this._setRuleField(normalizeParams(sp.params));
            if (this._isActive()) this._reload();
        });

        const ruleInput = $('lenia3dRule');
        this._on($('applyLenia3DRuleBtn'), 'click', () => this._applyRule());
        this._on($('randomLenia3DRuleBtn'), 'click', () => this._applyRandomRule());
        this._on(ruleInput, 'keydown', (e) => {
            if (e.key === 'Enter') this._applyRule();
        });
        // Editar la regla a mano deja de corresponder a una especie
        this._on(ruleInput, 'input', () => {
            if (speciesSelect) speciesSelect.value = '';
        });

        this._on(sizeSelect, 'change', () => {
            if (this._isActive()) this._reload();
        });
        this._on($('lenia3dPlaceBtn'), 'click', () => {
            if (this._isActive()) this._reload();
        });
        this._on($('lenia3dAddBtn'), 'click', () => this._add());
        this._on($('lenia3dSoupBtn'), 'click', () => {
            if (this._isActive()) this.automaton.randomize();
        });

        for (const id of ['lenia3dView', 'lenia3dIso', 'lenia3dDensity', 'lenia3dCut']) {
            this._on($(id), 'input', () => this._applyView());
        }
        for (const id of ['lenia3dFollow', 'lenia3dAutoRotate']) {
            this._on($(id), 'change', () => this._applyView());
        }
    }

    // =========================================
    // LECTURA DEL PANEL
    // =========================================

    /**
     * @returns {ReturnType<typeof parseLeniaRule>}
     * @throws {import('../config/lenia-rules.js').LeniaRuleError}
     */
    readRule() {
        return parseLeniaRule(document.getElementById('lenia3dRule')?.value ?? '');
    }

    readSize() {
        const {SIZES, DEFAULT_SIZE} = AppConfig.LENIA3D;
        const size = parseInt(document.getElementById('lenia3dSize')?.value, 10);
        return SIZES.includes(size) ? size : DEFAULT_SIZE;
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
                this._species = doc.groups.flatMap(g => g.species);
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
     */
    start() {
        const {automaton: a} = this;
        a.renderer.setEngine(a.lenia3dEngine);
        this._applyView();
        this._load(this._startRule());
        a.generation = 0;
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
        return this.automaton.specialMode === SpecialEngineManager.MODES.LENIA3D &&
            !!this.automaton.lenia3dEngine?.isActive;
    }

    _fillSpeciesSelect(groups) {
        const select = document.getElementById('lenia3dSpecies');
        if (!select) return;
        const custom = new Option(t('lenia.species.custom'), '');
        custom.dataset.i18n = 'lenia.species.custom';
        let index = 0;
        const optgroups = groups.map(g => {
            const og = document.createElement('optgroup');
            og.label = g.name;
            og.append(...g.species.map(s => new Option(s.name ? `${s.name} (${s.code})` : s.code, String(index++))));
            return og;
        });
        select.replaceChildren(...optgroups, custom);
        select.value = '0';
        select.disabled = false;
    }

    _selectedSpecies() {
        const value = document.getElementById('lenia3dSpecies')?.value;
        return value ? this._species?.[Number(value)] ?? null : null;
    }

    /** Regla de la especie elegida, o la escrita. */
    _panelRule() {
        const sp = this._selectedSpecies();
        return sp ? normalizeParams(sp.params) : this.readRule();
    }

    /**
     * Regla con que arranca el modo. Si su núcleo no entra en el tamaño elegido, pasa
     * al primero en que entre; si no hay, a la primera especie.
     */
    _startRule() {
        const engine = this.automaton.lenia3dEngine;
        const params = this._panelRule();
        if (engine.fits(params.R, this.readSize())) return params;
        const size = AppConfig.LENIA3D.SIZES.find(s => engine.fits(params.R, s));
        if (size) {
            document.getElementById('lenia3dSize').value = String(size);
            return params;
        }
        this._fits(params, this.readSize());   // avisa
        document.getElementById('lenia3dSpecies').value = '0';
        return this._panelRule();
    }

    /** Mundo nuevo con la regla dada: la especie del panel en el centro, o una sopa. */
    _load(params) {
        const engine = this.automaton.lenia3dEngine;
        const sp = this._selectedSpecies();
        engine.load({size: this.readSize(), params, cells: sp ? decodeLeniaCells3D(sp.cells) : null});
        if (!sp) engine.randomize();
        this._setRuleField(params);
    }

    /** Especie, tamaño o "Colocar" con el modo activo: mundo nuevo, en pausa. */
    _reload() {
        const engine = this.automaton.lenia3dEngine;
        // Sin especie sigue la regla en uso: la escrita puede estar a medio editar
        const params = this._selectedSpecies() ? this._panelRule() : engine.params;
        if (!this._fits(params, this.readSize())) {
            this._syncSize();
            return;
        }
        this._stop();
        this._load(params);
        this._onUpdateHeader();
    }

    /** Otra criatura de la especie elegida, con la regla en uso; la simulación sigue. */
    _add() {
        const sp = this._selectedSpecies();
        if (sp && this._isActive()) this.automaton.lenia3dEngine.add(decodeLeniaCells3D(sp.cells));
    }

    /** El núcleo (2R + 1) entra en el cubo; si no, avisa. */
    _fits({R}, size) {
        if (this.automaton.lenia3dEngine.fits(R, size)) return true;
        this._onShowNotification(t('lenia.error.world', {size: `${size}³`}), 'warning', 3000);
        return false;
    }

    /** El selector de tamaño vuelve al del mundo en uso. */
    _syncSize() {
        const select = document.getElementById('lenia3dSize');
        if (select) select.value = String(this.automaton.lenia3dEngine.n);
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
        const engine = this.automaton.lenia3dEngine;
        if (!this._fits(params, engine.n)) return false;
        engine.setParams(params);
        this._onUpdateHeader();
        this._onShowNotification(t('notif.lenia.rule', {rule: formatLeniaRule(params)}), 'info', 1500);
        return true;
    }

    /** "Aleatoria": anillos, μ y σ al azar con el R y el T actuales, sobre una sopa nueva. */
    _applyRandomRule() {
        const engine = this._isActive() ? this.automaton.lenia3dEngine : null;
        const fallback = engine?.params ?? {R: 10, T: 10};
        let current;
        try {
            current = this.readRule();
            if (engine && !engine.fits(current.R)) current = fallback;
        } catch {
            current = fallback;
        }
        const input = document.getElementById('lenia3dRule');
        if (input) input.value = randomLeniaRule(current);
        const speciesSelect = document.getElementById('lenia3dSpecies');
        if (speciesSelect) speciesSelect.value = '';
        if (this._applyRule()) this.automaton.randomize();
    }

    /** Vista del panel al renderer; el umbral es de la superficie y la densidad, de la niebla. */
    _applyView() {
        const value = (id) => Number(document.getElementById(id)?.value);
        const checked = (id) => !!document.getElementById(id)?.checked;
        const view = {
            mode: value('lenia3dView'),
            iso: value('lenia3dIso') / 100,
            density: value('lenia3dDensity') / 100,
            cut: value('lenia3dCut') / 100,
            follow: checked('lenia3dFollow'),
        };
        this._text('lenia3dIsoValue', view.iso.toFixed(2));
        this._text('lenia3dDensityValue', `${value('lenia3dDensity')}%`);
        this._text('lenia3dCutValue', `${value('lenia3dCut')}%`);
        document.getElementById('lenia3dIsoGroup')?.toggleAttribute('hidden', view.mode !== 0);
        document.getElementById('lenia3dDensityGroup')?.toggleAttribute('hidden', view.mode !== 1);
        if (!this.automaton.lenia3dEngine) return;
        const {renderer} = this.automaton;
        Object.assign(renderer.view, view);
        renderer.autoRotate = checked('lenia3dAutoRotate');
        renderer.requestRender();
    }

    _stop() {
        if (!this.automaton.isRunning) return;
        this.automaton.stop();
        eventBus.emit(Events.AUTOMATON_RUNNING_CHANGED, {isRunning: false});
    }

    _setRuleField(params) {
        const input = document.getElementById('lenia3dRule');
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

export {Lenia3DController};
