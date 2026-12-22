import {t} from './i18n.js';
import {AppConfig} from '../utils/config.js';
import {SpecialEngineManager} from '../core/engines/special-engine-manager.js';
import {parseRule3D, PRESETS_3D, Rule3DError, seedRadiusFor} from '../config/rules3d.js';
import {randomRule3D} from '../config/random-rules.js';
import {measureCanvasArea} from './grid-fit.js';

/**
 * CA3DController — Panel del modo 3D (subacordeón "Autómatas 3D").
 *
 * Responsabilidad: leer y sincronizar los controles del panel (ejemplo, regla,
 * volumen, bordes toroidales, siembra, color, oclusión, bordes de los cubos,
 * autorrotación) y aplicarlos al motor y al renderer 3D. La activación y la exclusión con los demás modos son de
 * SpecialModeController, que llama a start() una vez cargado el motor.
 *
 * Siembra: una caja centrada con radio y densidad propios, no la densidad
 * global de "Aleatoriedad" (pensada para llenar el plano). Aleatorio (A) en el
 * modo 3D usa esta misma siembra vía SpecialEngineManager.configure3D.
 */
class CA3DController {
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
        this._presetSeed = null;   // siembra del ejemplo elegido (para recalcular con otro volumen)

        automaton._engineManager.configure3D({
            measureArea: () => measureCanvasArea(),
            readSeed: () => this.readSeed()
        });
    }

    bindEvents() {
        const $ = (id) => document.getElementById(id);

        const presetSelect = $('ca3dPreset');
        if (presetSelect) {
            presetSelect.replaceChildren(...PRESETS_3D.map((p, i) => new Option(p.name, String(i))));
            const custom = new Option(t('ca3d.preset.custom'), '');
            custom.dataset.i18n = 'ca3d.preset.custom';
            presetSelect.append(custom);
        }
        const sizeSelect = $('ca3dSize');
        if (sizeSelect) {
            sizeSelect.replaceChildren(...AppConfig.VOLUME.SIZES.map(s => new Option(`${s}³`, String(s))));
            sizeSelect.value = String(AppConfig.VOLUME.DEFAULT_SIZE);
        }
        this._syncRadiusMax();
        const defaultIndex = PRESETS_3D.findIndex(p => p.name === AppConfig.VOLUME.DEFAULT_PRESET);
        this._selectPreset(Math.max(0, defaultIndex));

        this._on(presetSelect, 'change', () => {
            if (presetSelect.value === '') return;
            this._selectPreset(Number(presetSelect.value));
            if (this._isActive()) this._applyRule({reseed: true});
        });

        const ruleInput = $('ca3dRule');
        this._on($('applyCA3DRuleBtn'), 'click', () => this._applyRule({fromInput: true}));
        // "Aleatoria": como elegir un ejemplo, la regla nueva arranca sobre una siembra
        // nueva (con la caja y la densidad del panel)
        this._on($('randomCA3DRuleBtn'), 'click', () => {
            ruleInput.value = randomRule3D();
            if (presetSelect) presetSelect.value = '';
            this._presetSeed = null;
            this._applyRule({fromInput: true, reseed: true});
        });
        this._on(ruleInput, 'keydown', (e) => {
            if (e.key === 'Enter') this._applyRule({fromInput: true});
        });
        // Editar la regla a mano deja de corresponder a un ejemplo
        this._on(ruleInput, 'input', () => {
            if (presetSelect) presetSelect.value = '';
            this._presetSeed = null;
        });

        this._on(sizeSelect, 'change', () => {
            this._syncRadiusMax();
            if (this._presetSeed) this._setSeedFields(this._presetSeed);
            if (this._isActive()) this._resizeVolume();
        });

        // Toroidal o cerrado: cambia la regla de vecindad en las caras, en caliente
        this._on($('ca3dWrap'), 'change', () => {
            if (!this._isActive()) return;
            this.automaton.ca3dEngine.setWrap(this.readWrap());
            this.automaton.render();
            this._onUpdateHeader();
        });

        const radius = $('ca3dRadius');
        this._on(radius, 'input', () => {
            this._text('ca3dRadiusValue', radius.value);
            this._presetSeed = null;
        });
        const density = $('ca3dDensity');
        this._on(density, 'input', () => {
            this._text('ca3dDensityValue', `${density.value}%`);
            this._presetSeed = null;
        });
        this._on($('ca3dSeedBtn'), 'click', () => {
            if (this._isActive()) this.automaton.randomize();
        });

        this._on($('ca3dScheme'), 'change', () => this._applyView());
        const occlusion = $('ca3dOcclusion');
        this._on(occlusion, 'input', () => {
            this._text('ca3dOcclusionValue', `${occlusion.value}%`);
            this._applyView();
        });
        this._on($('ca3dBorders'), 'change', () => this._applyView());
        this._on($('ca3dAutoRotate'), 'change', () => this._applyView());
    }

    // =========================================
    // LECTURA DEL PANEL
    // =========================================

    /**
     * @returns {import('../config/rules3d.js').Rule3D}
     * @throws {Rule3DError}
     */
    readRule() {
        return parseRule3D(document.getElementById('ca3dRule')?.value ?? '');
    }

    /** @returns {{radius: number, density: number}} */
    readSeed() {
        const radius = parseInt(document.getElementById('ca3dRadius')?.value, 10) || 8;
        const density = (parseInt(document.getElementById('ca3dDensity')?.value, 10) || 30) / 100;
        return {radius, density};
    }

    readWrap() {
        return document.getElementById('ca3dWrap')?.checked !== false;
    }

    /** G en el modo 3D: conmuta el borde de los cubos (opción del panel). */
    toggleBorders() {
        const box = document.getElementById('ca3dBorders');
        if (!box) return;
        box.checked = !box.checked;
        this._applyView();
    }

    readSize() {
        const size = parseInt(document.getElementById('ca3dSize')?.value, 10);
        return AppConfig.VOLUME.SIZES.includes(size) ? size : AppConfig.VOLUME.DEFAULT_SIZE;
    }

    /** Mensaje traducido de un error de regla. */
    ruleErrorMessage(error) {
        return error instanceof Rule3DError
            ? t(`ca3d.error.${error.code}`, error.params)
            : String(error?.message ?? error);
    }

    // =========================================
    // CICLO DE VIDA
    // =========================================

    /**
     * Arma el volumen con la regla dada, lo conecta al renderer y siembra.
     * Llamado por SpecialModeController después de cargar el motor.
     * @param {import('../config/rules3d.js').Rule3D} rule
     */
    start(rule) {
        const engine = this.automaton.ca3dEngine;
        engine.activate({size: this.readSize(), rule, wrap: this.readWrap()});
        this.automaton.renderer.setEngine(engine);
        this._applyView();
        engine.reseed(this.readSeed());
        this.automaton.generation = 0;
        this.automaton.updateStats(engine.getPopulation());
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
        return this.automaton.specialMode === SpecialEngineManager.MODES.CA3D &&
            !!this.automaton.ca3dEngine?.isActive;
    }

    /** Carga regla y siembra del ejemplo en el panel (sin tocar el motor). */
    _selectPreset(index) {
        const preset = PRESETS_3D[index];
        if (!preset) return;
        const select = document.getElementById('ca3dPreset');
        if (select) select.value = String(index);
        const input = document.getElementById('ca3dRule');
        if (input) input.value = preset.rule;
        this._presetSeed = preset.seed;
        this._setSeedFields(preset.seed);
    }

    _setSeedFields(seed) {
        const radius = seedRadiusFor(seed, this.readSize());
        const density = Math.round(seed.density * 100);
        const r = document.getElementById('ca3dRadius');
        const d = document.getElementById('ca3dDensity');
        if (r) r.value = String(radius);
        if (d) d.value = String(density);
        this._text('ca3dRadiusValue', String(radius));
        this._text('ca3dDensityValue', `${density}%`);
    }

    /** El radio no supera medio lado del volumen. */
    _syncRadiusMax() {
        const r = document.getElementById('ca3dRadius');
        if (!r) return;
        const max = Math.floor(this.readSize() / 2);
        r.max = String(max);
        if (parseInt(r.value, 10) > max) {
            r.value = String(max);
            this._text('ca3dRadiusValue', String(max));
        }
    }

    /**
     * Aplica la regla del panel al motor activo.
     * @param {Object} opts
     * @param {boolean} [opts.reseed] — limpiar y sembrar (al elegir un ejemplo)
     * @param {boolean} [opts.fromInput] — regla escrita a mano: normalizar el campo
     */
    _applyRule({reseed = false, fromInput = false} = {}) {
        let rule;
        try {
            rule = this.readRule();
        } catch (e) {
            this._onShowNotification(t('notif.rule.error', {message: this.ruleErrorMessage(e)}), 'warning', 3000);
            return;
        }
        if (fromInput) {
            const input = document.getElementById('ca3dRule');
            if (input) input.value = rule.text;
        }
        if (!this._isActive()) return;

        const engine = this.automaton.ca3dEngine;
        // Cambiar la regla en caliente es válido (combinar reglas sobre el mismo volumen)
        engine.setRule(rule);
        if (reseed) {
            this.automaton.randomize();
        } else {
            this.automaton.updateStats(engine.getPopulation());
            this.automaton.render();
        }
        this._onUpdateHeader();
        this._onShowNotification(t('notif.ca3d.rule', {rule: rule.text}), 'info', 1500);
    }

    /** Volumen nuevo del tamaño elegido, con la regla actual, sembrado. */
    _resizeVolume() {
        const engine = this.automaton.ca3dEngine;
        const size = this.readSize();
        if (engine.sx === size) return;
        try {
            engine.resize(size, size, size);
            this.automaton.renderer.setEngine(engine);
        } catch (e) {
            // Volumen mayor que MAX_3D_TEXTURE_SIZE de esta GPU
            console.error('Volumen 3D:', e);
            this._onShowNotification(t('notif.ca3d.sizeError', {size}), 'warning', 3000);
            return;
        }
        this.automaton.randomize();
        this._onUpdateHeader();
    }

    /** Color, oclusión, bordes de los cubos y autorrotación del panel al renderer 3D. */
    _applyView() {
        if (!this._isActive()) return;
        const renderer = this.automaton.renderer;
        renderer.scheme = parseInt(document.getElementById('ca3dScheme')?.value, 10) || 0;
        renderer.occlusion = (parseInt(document.getElementById('ca3dOcclusion')?.value, 10) || 0) / 100;
        renderer.showGrid = !!document.getElementById('ca3dBorders')?.checked;
        renderer.autoRotate = !!document.getElementById('ca3dAutoRotate')?.checked;
        renderer.requestRender();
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

export {CA3DController};
