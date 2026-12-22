import {t} from './i18n.js';
import {eventBus, Events} from '../infrastructure/event-bus.js';
import {
    formatNeighborCounts,
    parseCustomRule,
    parseNeighborCounts,
    ruleCountLimit,
    usesDigitNotation
} from '../config/rules.js';
import {rulesLoader} from '../config/rules-loader.js';
import {randomLifeLikeRule} from '../config/random-rules.js';
import {SpecialEngineManager} from '../core/engines/special-engine-manager.js';
import {NeighborhoodType} from '../core/neighborhood-calculator.js';

/**
 * RuleController — Gestión del selector de reglas B/S y la regla custom.
 *
 * Responsabilidades:
 *   - Poblar #ruleSelector con las reglas de rulesLoader.RULES
 *   - Cambiar la regla activa (changeRule)
 *   - Aplicar una regla custom B/S/C (applyCustomRule)
 *   - Formato de los campos B y S según la vecindad (syncRuleFields): un dígito
 *     por conteo hasta 9 vecinos ("23"); con más, números y rangos ("34-45 50").
 *     El límite con que están escritos queda en data-count-limit de cada campo:
 *     cualquier lector los parsea con ese formato (readRuleFields).
 *
 * Dependencias externas (inyectadas):
 *   - automaton               — instancia de CellularAutomaton
 *   - onActivateGenerations   — (birth, survival, numStates) activa Generations
 *   - onDeactivateGenerations — () desactiva Generations
 *   - onUpdateHeader          — () actualiza el header
 *   - onUpdateRuleInfo        — (rule) actualiza el display de info de regla
 *   - onShowNotification      — (message, type, duration) muestra un aviso
 *   - onApplyRuleText         — async (text) => {status, notation?} aplica una regla en
 *                               notación de Golly (ImportExportController.applyRuleText)
 *   - addEventListener        — helper compartido de registro+cleanup
 */
class RuleController {

    constructor({
                    automaton,
                    onActivateGenerations,
                    onDeactivateGenerations,
                    onUpdateHeader,
                    onUpdateRuleInfo,
                    onShowNotification,
                    onApplyRuleText,
                    addEventListener
                }) {
        this.automaton = automaton;
        this._onActivateGenerations = onActivateGenerations;
        this._onDeactivateGenerations = onDeactivateGenerations;
        this._onUpdateHeader = onUpdateHeader;
        this._onUpdateRuleInfo = onUpdateRuleInfo;
        this._onShowNotification = onShowNotification;
        this._onApplyRuleText = onApplyRuleText;
        this._addEventListener = addEventListener;
    }

    /**
     * ¿Es una regla completa ("B3/S23", "B2/S/C3", "R5,C0,S34-58,B34-45,NM", "Life")
     * y no solo conteos para un campo ("23", "34-45 50")? Los conteos no llevan letras
     * ni "/".
     * @param {string} text
     * @returns {boolean}
     */
    static _looksLikeFullRule(text) {
        const s = text.trim();
        return s.length > 0 && s.length <= 2000 && /[a-z/]/i.test(s);
    }

    /** @returns {HTMLInputElement[]} campos B y S de la regla custom */
    static _ruleFields() {
        return ['birthInput', 'survivalInput'].map(id => document.getElementById(id)).filter(Boolean);
    }

    /** Límite de conteo con que está escrito el campo (8 hasta la primera sincronización). */
    static _fieldLimit(input) {
        return Number(input?.dataset.countLimit) || 8;
    }

    /**
     * Lee y parsea los campos B y S con el formato en que están escritos. Para
     * cualquier lector de los campos (también Generations).
     * @returns {{birth: number[], survival: number[]}}
     * @throws {RuleFormatError}
     */
    static readRuleFields() {
        const [birth, survival] = RuleController._ruleFields();
        return parseCustomRule(birth?.value ?? '', survival?.value ?? '', RuleController._fieldLimit(birth));
    }

    /**
     * Mensaje de un error de regla para la UI: los de rules.js traen clave de i18n.
     * @param {Error} error
     * @returns {string}
     */
    static errorMessage(error) {
        return error?.key ? t(error.key, error.params) : error?.message;
    }

    /**
     * Filtra lo que se escribe o pega en un campo B/S según su formato:
     *  - dígitos: solo 0 al límite y sin repetir (cada dígito es un conteo).
     *  - números y rangos: dígitos, espacios, comas, "-" y ".".
     * Conserva la posición del cursor.
     * @param {HTMLInputElement} input
     */
    static _sanitizeRuleInput(input) {
        const limit = RuleController._fieldLimit(input);
        const digits = usesDigitNotation(limit);
        const maxDigit = String(Math.min(limit, 9));
        const raw = input.value;
        const caret = input.selectionStart ?? raw.length;
        let clean = '', caretClean = 0;
        for (let i = 0; i < raw.length; i++) {
            const ch = raw[i];
            const keep = digits
                ? ch >= '0' && ch <= maxDigit && !clean.includes(ch)
                : /[\d\s,.\-]/.test(ch);
            if (keep) {
                clean += ch;
                if (i < caret) caretClean++;
            }
        }
        if (clean === raw) return;
        input.value = clean;
        input.setSelectionRange(caretClean, caretClean);
    }

    /** Reescribe el campo en su forma canónica si es válido (rangos compactados, ordenado). */
    static _normalizeRuleInput(input) {
        const limit = RuleController._fieldLimit(input);
        try {
            input.value = formatNeighborCounts(parseNeighborCounts(input.value, limit), limit);
        } catch {
            // inválido: el error se muestra al aplicar
        }
    }

    /**
     * Pegado de una regla completa: en los campos B y S, o en cualquier lugar que no
     * sea editable con "Personalizada" seleccionada. Lo demás sigue su curso (pegar
     * conteos en un campo, texto en otros inputs).
     * @param {ClipboardEvent} e
     */
    _onPaste(e) {
        const text = e.clipboardData?.getData('text/plain') ?? '';
        if (!RuleController._looksLikeFullRule(text)) return;

        const target = e.target;
        const inRuleField = RuleController._ruleFields().includes(target);
        if (!inRuleField) {
            const editable = target instanceof HTMLElement
                && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
            if (editable || document.getElementById('ruleSelector')?.value !== 'custom') return;
        }

        e.preventDefault();
        this._applyPastedRule(text.trim());
    }

    async _applyPastedRule(text) {
        const rule = text.replace(/\s+/g, '');
        const {status, notation} = await this._onApplyRuleText(rule);
        if (status === 'applied') {
            this._onShowNotification?.(t('notif.rule.pasted', {rule: notation}), 'info', 2500);
        } else {
            const key = status === 'locked' ? 'notif.rule.pasteNotApplied' : 'notif.rule.pasteUnsupported';
            this._onShowNotification?.(t(key, {rule}), 'warning', 4000);
        }
    }

    bindEvents() {
        this._addEventListener(
            document.getElementById('ruleSelector'), 'change', () => this.changeRule()
        );
        this._addEventListener(
            document.getElementById('applyCustomRuleBtn'), 'click', () => this.applyCustomRule()
        );
        this._addEventListener(
            document.getElementById('randomCustomRuleBtn'), 'click', () => this.applyRandomRule()
        );
        for (const input of RuleController._ruleFields()) {
            this._addEventListener(input, 'input', () => RuleController._sanitizeRuleInput(input));
            // Al salir del campo se compacta ("34 35 36 40" → "34-36 40"); si no es
            // válido queda como está y el error aparece al aplicar
            this._addEventListener(input, 'change', () => RuleController._normalizeRuleInput(input));
        }
        this._addEventListener(document, 'paste', (e) => this._onPaste(e));
        this.syncRuleFields();
    }

    /**
     * Ajusta los campos B y S a la vecindad activa: formato (dígitos o números y
     * rangos), placeholder, largo máximo y pista. Convierte lo escrito desde el
     * formato anterior y quita, con un aviso, los conteos que superan el nuevo
     * límite. Llamar al iniciar y al cambiar la vecindad.
     */
    syncRuleFields() {
        const limit = ruleCountLimit(this.automaton.neighborCount);
        const digits = usesDigitNotation(limit);
        const dropped = new Set();

        for (const input of RuleController._ruleFields()) {
            const prev = RuleController._fieldLimit(input);
            if (prev !== limit) {
                let values = null;
                try {
                    values = parseNeighborCounts(input.value, prev);
                } catch {
                    // Texto inválido: se conserva si el formato no cambia; si cambia, se
                    // descarta (en el formato nuevo significaría otra cosa: "36" ≠ 3 y 6)
                }
                if (values) {
                    for (const n of values) if (n > limit) dropped.add(n);
                    input.value = formatNeighborCounts(values.filter(n => n <= limit), limit);
                } else if (usesDigitNotation(prev) !== digits) {
                    input.value = '';
                }
            }
            input.dataset.countLimit = String(limit);
            input.placeholder = `0–${limit}`;
            input.maxLength = digits ? limit + 1 : 400;
        }

        this.updateRuleFormatHint();
        this._refreshCustomRuleLabel();
        if (dropped.size > 0) {
            this._onShowNotification?.(t('notif.rule.countsDropped', {
                max: limit, values: formatNeighborCounts([...dropped], Infinity, ', ')
            }), 'warning', 4000);
        }
    }

    /** Texto de la pista de formato bajo los campos (también al cambiar de idioma). */
    updateRuleFormatHint() {
        const hint = document.getElementById('ruleFormatHint');
        if (!hint) return;
        const limit = RuleController._fieldLimit(RuleController._ruleFields()[0]);
        hint.textContent = usesDigitNotation(limit)
            ? t('config.rule.hint.digits')
            : t('config.rule.hint.list', {max: limit});
    }

    /** Notación de la regla custom en el selector: depende de la vecindad activa. */
    _refreshCustomRuleLabel() {
        const custom = rulesLoader.RULES?.custom;
        if (!custom || (custom.birth.length === 0 && custom.survival.length === 0)) return;
        custom.ruleString = this.automaton.formatRule(custom.birth, custom.survival);
        const option = [...(document.getElementById('ruleSelector')?.options ?? [])]
            .find(o => o.value === 'custom');
        if (option) option.textContent = `${t('config.rule.custom')} (${custom.ruleString})`;
    }

    loadRules() {
        const selector = document.getElementById('ruleSelector');
        if (!selector) return;

        while (selector.options.length > 0) selector.removeItem(0);

        Object.keys(rulesLoader.RULES).forEach(key => {
            const rule = rulesLoader.RULES[key];
            const option = document.createElement('option');
            option.value = key;

            option.textContent = (key === 'custom' && rule.birth.length > 0 && rule.survival.length > 0)
                ? `${t('config.rule.custom')} (${rule.ruleString})`
                : `${rule.name} (${rule.ruleString})`;

            selector.appendChild(option);
        });

        if (rulesLoader.RULES.conway) {
            selector.value = 'conway';
            this._onUpdateRuleInfo(rulesLoader.RULES.conway);
        }
    }

    changeRule() {
        const selector = document.getElementById('ruleSelector');

        if (selector.value === 'custom') {
            this._fillRuleFields(this.automaton.rule);

        } else if (rulesLoader.RULES?.[selector.value]) {
            const rule = rulesLoader.RULES[selector.value];
            this._fillRuleFields(rule);

            if (this.automaton.specialMode === SpecialEngineManager.MODES.GENERATIONS) {
                const numStates = parseInt(document.getElementById('generationsStates')?.value) || 3;
                this._onActivateGenerations(rule.birth, rule.survival, numStates);
            } else {
                const statesSlider = document.getElementById('generationsStates');
                const statesDisplay = document.getElementById('generationsStatesDisplay');
                if (statesSlider) statesSlider.value = '2';
                if (statesDisplay) statesDisplay.textContent = '2';

                this.automaton.setRule(rule.birth, rule.survival);
                this._onUpdateHeader();
                eventBus.emit(Events.AUTOMATON_FILTER_CHANGED, {
                    mode: SpecialEngineManager.MODES.STANDARD,
                    rule: rule.ruleString
                });
            }
        }

        selector.blur();
    }

    /** Vacía los campos B y S. */
    clearRuleFields() {
        for (const input of RuleController._ruleFields()) input.value = '';
    }

    /** Escribe una regla en los campos B y S con su formato actual. */
    _fillRuleFields({birth, survival}) {
        const [birthInput, survivalInput] = RuleController._ruleFields();
        const limit = RuleController._fieldLimit(birthInput);
        birthInput.value = formatNeighborCounts(birth, limit);
        survivalInput.value = formatNeighborCounts(survival, limit);
    }

    /** Aplica la regla escrita en los campos B, S y C. */
    applyCustomRule() {
        const numStates = parseInt(document.getElementById('generationsStates')?.value) || 2;
        try {
            const {birth, survival} = RuleController.readRuleFields();
            return this._applyRule(birth, survival, numStates);
        } catch (error) {
            alert(`Error: ${RuleController.errorMessage(error)}`);
        }
    }

    /**
     * Botón "Aleatoria": B/S al azar para la vecindad activa (con C > 2, Generations
     * cuenta solo los 8 vecinos de Moore) con la C elegida, escrita en los campos y
     * aplicada.
     */
    async applyRandomRule() {
        const states = parseInt(document.getElementById('generationsStates')?.value) || 2;
        const limit = ruleCountLimit(this.automaton.neighborCount);
        const {birth, survival} = randomLifeLikeRule(states > 2 ? Math.min(8, limit) : limit);
        await this.applyRule({birth, survival, states});
        const notation = this.automaton.formatRule(birth, survival) + (states > 2 ? `/C${states}` : '');
        this._onShowNotification?.(t('notif.rule.enabled', {rule: notation}), 'info', 2000);
    }

    /**
     * Aplica una regla que no viene de los campos (p. ej. la de un RLE importado):
     * la escribe en B, S y C y la activa como si se aplicara a mano. La vecindad
     * ya tiene que estar ajustada (el formato de los campos depende de ella).
     * @param {{birth: number[], survival: number[], states?: number}} rule
     * @returns {Promise<void>} resuelve cuando el motor quedó activo (Generations carga async)
     */
    async applyRule({birth, survival, states = 2}) {
        const statesSlider = document.getElementById('generationsStates');
        const statesDisplay = document.getElementById('generationsStatesDisplay');
        if (statesSlider) statesSlider.value = String(states);
        if (statesDisplay) statesDisplay.textContent = String(states);
        this._fillRuleFields({birth, survival});
        await this._applyRule(birth, survival, states);
    }

    _applyRule(birth, survival, numStates) {
        if (numStates > 2) {
            // Como el slider de estados: "Personalizada" en el selector, sin changeRule
            const selector = document.getElementById('ruleSelector');
            if (selector) selector.value = 'custom';
            return this._onActivateGenerations(birth, survival, numStates);
        }

        if (this.automaton.specialMode === SpecialEngineManager.MODES.GENERATIONS) {
            this._onDeactivateGenerations();
        }

        this.automaton.setRule(birth, survival);

        // El selector muestra la regla activa: el preset si coincide, si no "Personalizada"
        const selector = document.getElementById('ruleSelector');
        const presetKey = this._findPresetKey(birth, survival);
        let rule = rulesLoader.RULES?.[presetKey];
        if (!rule && rulesLoader.RULES?.custom) {
            rule = rulesLoader.RULES.custom;
            rule.survival = survival;
            rule.birth = birth;
            rule.ruleString = this.automaton.formatRule(birth, survival);
            const option = [...(selector?.options ?? [])].find(o => o.value === 'custom');
            if (option) option.textContent = `${t('config.rule.custom')} (${rule.ruleString})`;
        }
        if (!rule) return;
        if (selector) selector.value = presetKey ?? 'custom';

        this._onUpdateRuleInfo(rule);
        eventBus.emit(Events.AUTOMATON_FILTER_CHANGED, {
            mode: SpecialEngineManager.MODES.STANDARD,
            rule: rule.ruleString
        });
    }

    /**
     * Preset con esos B y S, o null. Solo con Moore radio 1: los presets son reglas
     * de esa vecindad y con otra su nombre ("Conway") no describiría lo que corre.
     */
    _findPresetKey(birth, survival) {
        if (this.automaton.core?.neighborhood?.toHrot() !== null) return null;
        const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
        return Object.keys(rulesLoader.RULES ?? {}).find(key => key !== 'custom'
            && same(rulesLoader.RULES[key].birth, birth)
            && same(rulesLoader.RULES[key].survival, survival)) ?? null;
    }
}

// =============================================================================

/**
 * NeighborhoodController — Grilla visual de vecindad y controles de tipo/radio.
 *
 * Responsabilidades:
 *   - Construir la grilla (2R+1)×(2R+1) con celdas activables por drag
 *   - Detectar si la selección coincide con Moore / Neumann / Custom
 *   - Aplicar la vecindad al autómata al cambiar tipo o radio
 *   - Actualizar el contador de vecinos activos
 *
 * Dependencias externas (inyectadas):
 *   - automaton           — instancia de CellularAutomaton
 *   - onUpdateHeader      — () => void
 *   - onUpdateNeighborhood— () => void  (actualiza el display de vecindad)
 *   - addEventListener    — helper compartido de registro+cleanup
 */
class NeighborhoodController {

    constructor({automaton, onUpdateHeader, onUpdateNeighborhood, addEventListener}) {
        this.automaton = automaton;
        this._onUpdateHeader = onUpdateHeader;
        this._onUpdateNeighborhood = onUpdateNeighborhood;
        this._addEventListener = addEventListener;
    }

    bindEvents() {
        const typeSelect = document.getElementById('neighborhoodType');
        const radiusSlider = document.getElementById('neighborhoodRadius');

        if (typeSelect) {
            this._addEventListener(typeSelect, 'change',
                (e) => this.changeNeighborhoodType(e.target.value)
            );
        }

        if (radiusSlider) {
            this._addEventListener(radiusSlider, 'input', (e) => {
                const radius = parseInt(e.target.value);
                this.changeNeighborhoodRadius(radius);
                const display = document.getElementById('radiusValue');
                if (display) display.textContent = e.target.value;
            });
        }

        this.renderGrid(this.automaton.neighborhoodRadius);
    }

    changeNeighborhoodType(type) {
        if (type === NeighborhoodType.CUSTOM) {
            this._applyCustomNeighborhood();
        } else {
            this.automaton.setNeighborhoodType(type);
        }
        this.renderGrid(this.automaton.neighborhoodRadius);
        this._onUpdateHeader();
    }

    /**
     * Aplica una vecindad que no viene de los controles (p. ej. la de un RLE
     * importado) y deja tipo, radio y grilla visual sincronizados con ella.
     * @param {{type: string, radius: number, offsets?: {dx: number, dy: number}[]}} neighborhood
     */
    applyNeighborhood({type, radius, offsets}) {
        if (type === NeighborhoodType.CUSTOM) {
            // El radio de la grilla visual primero: las celdas custom van dentro de ella
            this.automaton.setNeighborhoodRadius(radius);
            this.automaton.core.setNeighborhood({offsets});
            this._onUpdateNeighborhood();
        } else {
            this.automaton.setNeighborhoodType(type);
            this.automaton.setNeighborhoodRadius(radius);
        }

        const typeSelect = document.getElementById('neighborhoodType');
        if (typeSelect) typeSelect.value = type;
        const radiusSlider = document.getElementById('neighborhoodRadius');
        if (radiusSlider) radiusSlider.value = String(radius);
        const display = document.getElementById('radiusValue');
        if (display) display.textContent = String(radius);
        this.renderGrid(radius);
        this._onUpdateHeader();
    }

    changeNeighborhoodRadius(radius) {
        this.automaton.setNeighborhoodRadius(radius);
        this._onUpdateHeader();
        const display = document.getElementById('radiusValue');
        if (display) display.textContent = radius;
        this.renderGrid(radius);
    }

    /**
     * Construye (o reconstruye) la grilla visual de (2R+1)×(2R+1) celdas.
     *
     * Estado inicial según el tipo activo:
     *   - moore   → todas las celdas activas
     *   - neumann → solo el diamante (|dx|+|dy| ≤ R)
     *   - custom  → selección existente recortada al nuevo radio
     *
     * @param {number} radius
     */
    renderGrid(radius) {
        const container = document.getElementById('neighborhoodGrid');
        if (!container) return;

        const side = 2 * radius + 1;

        // Tamaño de celda adaptado al ancho disponible del panel.
        // clientWidth = 0 cuando el acordeón está cerrado → usar el panel lateral.
        const availableWidth =
            container.parentElement?.clientWidth ||
            document.getElementById('leftPanel')?.clientWidth ||
            document.querySelector('.config-section')?.clientWidth ||
            240;
        const gap = 3;
        const parentWidth = availableWidth - 16;
        const maxCellSize = Math.floor((parentWidth - gap * (side - 1)) / side);
        const cellSize = Math.max(8, Math.min(26, maxCellSize));

        container.style.gridTemplateColumns = `repeat(${side}, ${cellSize}px)`;
        container.style.gap = `${gap}px`;
        container.style.setProperty('--nc-size', `${cellSize}px`);
        container.innerHTML = '';

        const currentType = this.automaton.neighborhoodType;
        let activeSet;

        if (currentType === NeighborhoodType.MOORE) {
            activeSet = new Set();
            for (let dx = -radius; dx <= radius; dx++)
                for (let dy = -radius; dy <= radius; dy++)
                    if (dx !== 0 || dy !== 0) activeSet.add(`${dx},${dy}`);

        } else if (currentType === NeighborhoodType.NEUMANN) {
            activeSet = new Set();
            for (let dx = -radius; dx <= radius; dx++)
                for (let dy = -radius; dy <= radius; dy++)
                    if ((dx !== 0 || dy !== 0) && Math.abs(dx) + Math.abs(dy) <= radius)
                        activeSet.add(`${dx},${dy}`);

        } else {
            // Custom: conservar selección existente recortada al nuevo radio
            activeSet = new Set(
                this.automaton.core.neighborhood.offsets
                    .filter(o => Math.abs(o.dx) <= radius && Math.abs(o.dy) <= radius)
                    .map(o => `${o.dx},${o.dy}`)
            );
        }

        let _dragging = false;
        let _paintActive = false;

        this._addEventListener(document, 'mouseup', () => {
            _dragging = false;
        });

        for (let dy = -radius; dy <= radius; dy++) {
            for (let dx = -radius; dx <= radius; dx++) {
                const isCenter = dx === 0 && dy === 0;
                const cell = document.createElement('div');
                cell.className = 'neighborhood-cell' + (isCenter ? ' center' : '');
                cell.dataset.dx = String(dx);
                cell.dataset.dy = String(dy);

                if (isCenter) {
                    cell.textContent = '●';
                } else if (activeSet.has(`${dx},${dy}`)) {
                    cell.classList.add('active');
                }

                if (!isCenter) {
                    this._addEventListener(cell, 'mousedown', (e) => {
                        e.preventDefault();
                        _dragging = true;
                        _paintActive = !cell.classList.contains('active');
                        cell.classList.toggle('active', _paintActive);
                        this._onCellToggled();
                    });

                    this._addEventListener(cell, 'mouseenter', () => {
                        if (!_dragging) return;
                        if (cell.classList.contains('active') !== _paintActive) {
                            cell.classList.toggle('active', _paintActive);
                            this._onCellToggled();
                        }
                    });
                }

                container.appendChild(cell);
            }
        }

        this._updateNeighborCount();
    }

    _onCellToggled() {
        const radius = this.automaton.neighborhoodRadius;
        const detected = this._detectPresetType(radius);

        if (detected === NeighborhoodType.MOORE || detected === NeighborhoodType.NEUMANN) {
            this.automaton.setNeighborhoodType(detected);
        } else {
            this._applyCustomNeighborhood();
        }

        const typeSelect = document.getElementById('neighborhoodType');
        if (typeSelect) typeSelect.value = detected;

        this._updateNeighborCount();
        this._onUpdateHeader();
    }

    _detectPresetType(radius) {
        const container = document.getElementById('neighborhoodGrid');
        if (!container) return NeighborhoodType.CUSTOM;

        const active = new Set();
        container.querySelectorAll('.neighborhood-cell:not(.center)').forEach(cell => {
            if (cell.classList.contains('active')) active.add(`${cell.dataset.dx},${cell.dataset.dy}`);
        });

        const mooreSet = new Set();
        const neumannSet = new Set();
        for (let dx = -radius; dx <= radius; dx++) {
            for (let dy = -radius; dy <= radius; dy++) {
                if (dx === 0 && dy === 0) continue;
                const key = `${dx},${dy}`;
                mooreSet.add(key);
                if (Math.abs(dx) + Math.abs(dy) <= radius) neumannSet.add(key);
            }
        }

        const eq = (a, b) => a.size === b.size && [...a].every(k => b.has(k));
        if (eq(active, mooreSet)) return NeighborhoodType.MOORE;
        if (eq(active, neumannSet)) return NeighborhoodType.NEUMANN;
        return NeighborhoodType.CUSTOM;
    }

    _applyCustomNeighborhood() {
        const container = document.getElementById('neighborhoodGrid');
        if (!container) return;

        const offsets = [];
        container.querySelectorAll('.neighborhood-cell:not(.center)').forEach(cell => {
            if (cell.classList.contains('active')) {
                offsets.push({dx: parseInt(cell.dataset.dx), dy: parseInt(cell.dataset.dy)});
            }
        });

        this.automaton.core.setNeighborhood({offsets});
        this._updateNeighborCount();
        this._onUpdateNeighborhood();
    }

    _updateNeighborCount() {
        const countEl = document.getElementById('customNeighborCount');
        if (!countEl) return;
        const active = document.querySelectorAll('#neighborhoodGrid .neighborhood-cell.active').length;
        countEl.textContent = String(active);
    }
}

export {RuleController, NeighborhoodController};