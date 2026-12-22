import {t} from './i18n.js';
import {AppConfig} from '../utils/config.js';
import {SpecialEngineManager} from '../core/engines/special-engine-manager.js';
import {
    Cell3D,
    parsePyramidRule,
    parseRhombicRule,
    parseRule3D,
    PRESETS_3D,
    PRESETS_PYRAMID,
    PRESETS_RHOMBIC,
    Rule3DError,
    Seed3D,
    seedRadiusFor
} from '../config/rules3d.js';
import {randomPyramidRule, randomRhombicRule, randomRule3D} from '../config/random-rules.js';
import {measureCanvasArea} from './grid-fit.js';

/**
 * Radio desde el que la siembra se toma por grande al generar una regla al azar: las
 * pirámides pueden no llevar B1, y los dodecaedros buscan naves en lugar de cristales.
 */
const LARGE_SEED_RADIUS = Object.freeze({[Cell3D.PYRAMID]: 8, [Cell3D.RHOMBIC]: 4});

/** Siembra al azar que reemplaza a la de naves con una regla de dodecaedros al azar. */
const RHOMBIC_RANDOM_SEED = Object.freeze({radius: 8, density: 0.25});

/** Lo que cambia en el panel según el tipo de celda. */
const CELLS = Object.freeze({
    [Cell3D.CUBE]: {
        presets: PRESETS_3D,
        defaultPreset: AppConfig.VOLUME.DEFAULT_PRESET,
        parse: parseRule3D,
        random: () => randomRule3D(),
        ruleKey: 'ca3d.rule',
        hintKey: 'ca3d.rule.hint',
        placeholder: '4/4/5/M',
    },
    [Cell3D.PYRAMID]: {
        presets: PRESETS_PYRAMID,
        defaultPreset: AppConfig.VOLUME.DEFAULT_PYRAMID_PRESET,
        parse: parsePyramidRule,
        random: (radius) => randomPyramidRule(radius >= LARGE_SEED_RADIUS[Cell3D.PYRAMID]),
        ruleKey: 'ca3d.pyramid.rule',
        hintKey: 'ca3d.pyramid.rule.hint',
        placeholder: 'B135/S02',
    },
    [Cell3D.RHOMBIC]: {
        presets: PRESETS_RHOMBIC,
        defaultPreset: AppConfig.VOLUME.DEFAULT_RHOMBIC_PRESET,
        parse: parseRhombicRule,
        random: (radius) => randomRhombicRule(radius >= LARGE_SEED_RADIUS[Cell3D.RHOMBIC]),
        ruleKey: 'ca3d.rhombic.rule',
        hintKey: 'ca3d.rhombic.rule.hint',
        placeholder: '3/3/2',
    },
});

/**
 * CA3DController — Panel del modo 3D (subacordeón "Autómatas 3D").
 *
 * Responsabilidad: leer y sincronizar los controles del panel (tipo de celda,
 * ejemplo, regla, volumen, bordes toroidales, siembra, color, oclusión, corte, bordes
 * de las celdas, autorrotación) y aplicarlos al motor y al renderer 3D. La activación y
 * la exclusión con los demás modos son de SpecialModeController, que llama a start() una vez cargado el motor.
 *
 * Tipo de celda (cúbica, piramidal o dodecaedro rómbico): cambia el motor, los ejemplos
 * y la notación de la regla. El panel recuerda lo elegido en cada tipo. Los dodecaedros
 * suman la siembra de naves: la del último ejemplo que trae una, sola o en flota.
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
        this._cell = Cell3D.CUBE;
        this._ship = PRESETS_RHOMBIC.find(p => p.ship).ship;   // la que siembran Nave y Flota
        this._panelByCell = new Map();   // ejemplo, regla y siembra de cada tipo de celda

        automaton._engineManager.configure3D({
            measureArea: () => measureCanvasArea(),
            readSeed: () => this.readSeed(),
            readCell: () => this._cell
        });
    }

    bindEvents() {
        const $ = (id) => document.getElementById(id);

        const presetSelect = $('ca3dPreset');
        const sizeSelect = $('ca3dSize');
        if (sizeSelect) {
            sizeSelect.replaceChildren(...AppConfig.VOLUME.SIZES.map(s => new Option(`${s}³`, String(s))));
            sizeSelect.value = String(AppConfig.VOLUME.DEFAULT_SIZE);
        }
        this._syncRadiusMax();
        const cellSelect = $('ca3dCell');
        this._showCell(CELLS[cellSelect?.value] ? cellSelect.value : Cell3D.CUBE);
        this._on(cellSelect, 'change', () => this._switchCell(cellSelect.value));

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
            if (this.readSeedKind() !== Seed3D.RANDOM) {
                this._setSeedKind(Seed3D.RANDOM);
                this._setSeedFields(RHOMBIC_RANDOM_SEED);
            }
            ruleInput.value = CELLS[this._cell].random(this.readSeed().radius);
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

        const kindSelect = $('ca3dSeedKind');
        this._on(kindSelect, 'change', () => {
            this._setSeedKind(kindSelect.value);
            if (this._isActive()) this.automaton.randomize();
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
        const cut = $('ca3dCut');
        this._on(cut, 'input', () => {
            this._text('ca3dCutValue', `${cut.value}%`);
            this._applyView();
        });
        this._on($('ca3dBorders'), 'change', () => this._applyView());
        this._on($('ca3dAutoRotate'), 'change', () => this._applyView());
    }

    // =========================================
    // LECTURA DEL PANEL
    // =========================================

    /**
     * @returns {import('../config/rules3d.js').Rule3D|import('../config/rules3d.js').PyramidRule}
     * @throws {Rule3DError}
     */
    readRule() {
        return CELLS[this._cell].parse(document.getElementById('ca3dRule')?.value ?? '');
    }

    /** @returns {string} Seed3D; solo los dodecaedros siembran naves */
    readSeedKind() {
        const kind = document.getElementById('ca3dSeedKind')?.value;
        return this._cell === Cell3D.RHOMBIC && kind ? kind : Seed3D.RANDOM;
    }

    /** @returns {{kind: string, radius: number, density: number, ship: number[][]}} */
    readSeed() {
        const radius = parseInt(document.getElementById('ca3dRadius')?.value, 10) || 8;
        const density = (parseInt(document.getElementById('ca3dDensity')?.value, 10) || 30) / 100;
        return {kind: this.readSeedKind(), radius, density, ship: this._ship};
    }

    readWrap() {
        return document.getElementById('ca3dWrap')?.checked !== false;
    }

    /** G en el modo 3D: conmuta el borde de las celdas (opción del panel). */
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
     * @param {import('../config/rules3d.js').Rule3D|import('../config/rules3d.js').PyramidRule} rule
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

    /** Panel para un tipo de celda: ejemplos, notación y lo último elegido con él. */
    _showCell(cell) {
        this._cell = cell;
        const {presets, defaultPreset, ruleKey, hintKey, placeholder} = CELLS[cell];
        const select = document.getElementById('ca3dPreset');
        const input = document.getElementById('ca3dRule');
        if (!select || !input) return;

        const option = (key, value) => {
            const el = new Option(t(key), value);
            el.dataset.i18n = key;
            return el;
        };
        select.replaceChildren(
            ...presets.map((p, i) => p.id
                ? option(`ca3d.${cell}.${p.id}`, String(i))
                : new Option(p.name, String(i))),
            option('ca3d.preset.custom', ''));
        for (const [id, key] of [['ca3dRuleLabel', ruleKey], ['ca3dRuleHint', hintKey]]) {
            const el = document.getElementById(id);
            if (!el) continue;
            el.dataset.i18n = key;
            el.textContent = t(key);
        }
        input.placeholder = placeholder;

        const kindGroup = document.getElementById('ca3dSeedKindGroup');
        if (kindGroup) kindGroup.hidden = cell !== Cell3D.RHOMBIC;

        const saved = this._panelByCell.get(cell);
        if (!saved) {
            const index = presets.findIndex(p => (p.id ?? p.name) === defaultPreset);
            this._selectPreset(Math.max(0, index));
            return;
        }
        select.value = saved.preset;
        input.value = saved.rule;
        this._presetSeed = saved.presetSeed;
        this._setSeedKind(saved.seed.kind);
        // Un radio elegido a mano puede no entrar en el volumen actual: lo acota seedRadiusFor
        this._setSeedFields(saved.presetSeed ?? saved.seed);
    }

    /** Cambia el tipo de celda; con el modo activo, arranca el motor nuevo sembrado. */
    async _switchCell(cell) {
        if (!CELLS[cell] || cell === this._cell) return;
        this._panelByCell.set(this._cell, {
            preset: document.getElementById('ca3dPreset')?.value ?? '',
            rule: document.getElementById('ca3dRule')?.value ?? '',
            presetSeed: this._presetSeed,
            seed: this.readSeed()
        });
        this._showCell(cell);
        if (!this._isActive()) return;

        let rule;
        try {
            rule = this.readRule();
        } catch {
            // Quedó a medio escribir una regla inválida: arrancar con el ejemplo por defecto
            this._panelByCell.delete(cell);
            this._showCell(cell);
            rule = this.readRule();
        }
        if (!await this.automaton._engineManager.replace3DEngine(cell)) return;
        this.start(rule);
        this.automaton.randomize();
        this._onUpdateHeader();
        this._onShowNotification(t('notif.ca3d.rule', {rule: rule.text}), 'info', 1500);
    }

    /** Carga regla y siembra del ejemplo en el panel (sin tocar el motor). */
    _selectPreset(index) {
        const preset = CELLS[this._cell].presets[index];
        if (!preset) return;
        const select = document.getElementById('ca3dPreset');
        if (select) select.value = String(index);
        const input = document.getElementById('ca3dRule');
        if (input) input.value = preset.rule;
        if (preset.ship) this._ship = preset.ship;
        this._setSeedKind(preset.seed.kind ?? Seed3D.RANDOM);
        // Las naves no usan radio ni densidad: quedan los que había
        this._presetSeed = preset.ship ? null : preset.seed;
        if (this._presetSeed) this._setSeedFields(preset.seed);
    }

    /** Qué se siembra: el radio y la densidad solo cuentan al azar. */
    _setSeedKind(kind) {
        const select = document.getElementById('ca3dSeedKind');
        if (select) select.value = kind;
        const random = this.readSeedKind() === Seed3D.RANDOM;
        for (const id of ['ca3dRadiusGroup', 'ca3dDensityGroup']) {
            const group = document.getElementById(id);
            if (group) group.hidden = !random;
        }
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
            engine.resize(size);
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

    /** Color, oclusión, corte, bordes de las celdas y autorrotación del panel al renderer 3D. */
    _applyView() {
        if (!this._isActive()) return;
        const renderer = this.automaton.renderer;
        renderer.scheme = parseInt(document.getElementById('ca3dScheme')?.value, 10) || 0;
        renderer.occlusion = (parseInt(document.getElementById('ca3dOcclusion')?.value, 10) || 0) / 100;
        renderer.cut = (parseInt(document.getElementById('ca3dCut')?.value, 10) || 100) / 100;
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
