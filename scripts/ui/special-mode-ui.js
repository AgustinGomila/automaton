import {eventBus, Events} from '../infrastructure/event-bus.js';
import {SpecialEngineManager} from '../core/engines/special-engine-manager.js';
import {t} from './i18n.js';

/**
 * SpecialModeUI — Capa de presentación para los modos especiales del autómata.
 *
 * Responsabilidad exclusiva: operaciones DOM relacionadas con los modos
 * especiales (indicadores, paneles de controles, selectores, badges).
 *
 * No conoce los engines ni la lógica de activación. Recibe el automaton
 * solo para leer info de estado de los engines activos (solo lectura).
 *
 * Extraído de SpecialModeController para separar presentación de coordinación.
 */
class SpecialModeUI {

    /** @param {Object} automaton — instancia de CellularAutomaton (solo lectura) */
    constructor(automaton) {
        this.automaton = automaton;
    }

    // =========================================
    // PANELES DE CONTROLES
    // =========================================

    /**
     * Muestra u oculta un panel de controles de modo especial.
     * @param {string}  selector    — id del elemento (o selector CSS si cssQuery=true)
     * @param {boolean} show        — true para activar, false para desactivar
     * @param {boolean} cssQuery    — true para usar querySelector en lugar de getElementById
     * @param {boolean} toggleClass — true para aplicar la clase 'active' (default true)
     */
    toggleControls(selector, show, {cssQuery = false, toggleClass = true} = {}) {
        const el = cssQuery
            ? document.querySelector(selector)
            : document.getElementById(selector);
        if (!el) return;
        if (toggleClass) el.classList.toggle('active', show);
        el.style.opacity = show ? '1' : '0.5';
        el.style.pointerEvents = show ? 'all' : 'none';
    }

    toggleLangtonControls(show) {
        this.toggleControls('langtonControls', show);
    }

    toggleWireworldControls(show) {
        this.toggleControls('wireworldControls', show);
    }

    toggleWolframControls(show) {
        this.toggleControls('wolframControls', show);
    }

    toggleTriangleControls(show) {
        this.toggleControls('triangleControls', show);
    }

    toggleHexControls(show) {
        this.toggleControls('hexControls', show);
    }

    toggleCA3DControls(show) {
        this.toggleControls('ca3dControls', show);
    }

    toggleLeniaControls(show) {
        this.toggleControls('leniaControls', show);
    }

    toggleLenia3DControls(show) {
        this.toggleControls('lenia3dControls', show);
    }

    toggleRD2DControls(show) {
        this.toggleControls('.rd2d-info', show, {cssQuery: true, toggleClass: false});
    }

    // =========================================
    // SELECTORES COMPARTIDOS
    // =========================================

    /**
     * Habilita o deshabilita el selector de reglas y el de vecindad.
     * @param {boolean}     disabled     — true al activar un modo especial
     * @param {string|null} neighborhood — valor a asignar a neighborhoodType; null = no cambiar
     */
    setModeSelectors(disabled, neighborhood = null) {
        document.getElementById('ruleSelector').disabled = disabled;
        const neighborhoodSelect = document.getElementById('neighborhoodType');
        if (neighborhoodSelect) {
            if (neighborhood !== null) neighborhoodSelect.value = neighborhood;
            neighborhoodSelect.disabled = disabled;
        }
    }

    // =========================================
    // INDICADOR DE MODO
    // =========================================

    /**
     * Actualiza el indicador visual de modo activo (fila de modos, panel
     * "Opciones del modo" y `body[data-mode]`) y emite automaton:filterChanged.
     * @param {string} mode — SpecialEngineManager.MODES.X
     */
    updateModeIndicator(mode) {
        const isGenerations = mode === SpecialEngineManager.MODES.GENERATIONS;
        const isStandard = mode === SpecialEngineManager.MODES.STANDARD;
        const isStandardLike = isStandard || isGenerations;

        // Evento de filtro (PatternManager lo usa para filtrar patrones)
        if (isGenerations) {
            eventBus.emit(Events.AUTOMATON_FILTER_CHANGED, {
                mode,
                rule: undefined,
                skipStandardRuleUpdate: true
            });
        } else {
            eventBus.emit(Events.AUTOMATON_FILTER_CHANGED, {mode, rule: null});
        }

        // Generations es parte de Life-like 2D: comparte botón y panel (Reglas).
        // Lenia 3D, de Lenia: la dimensión se elige en su panel
        const barMode = isStandardLike ? SpecialEngineManager.MODES.STANDARD
            : mode === SpecialEngineManager.MODES.LENIA3D ? SpecialEngineManager.MODES.LENIA : mode;

        // El CSS muestra Reglas en Life-like y, en los especiales, solo el panel del modo.
        // data-engine es el motor real (Generations aparte): los controles que no aplican
        // a un motor llevan data-hide-in="motor …" y se ocultan
        document.body.dataset.mode = barMode;
        document.body.dataset.engine = mode;
        document.querySelectorAll('.mode-panel[data-mode-panel]').forEach(panel => {
            panel.hidden = panel.dataset.modePanel !== barMode;
        });

        let activeBtn = null;
        document.querySelectorAll('#modeBar .mode-btn[data-mode]').forEach(btn => {
            const active = btn.dataset.mode === barMode;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-pressed', String(active));
            if (active) activeBtn = btn;
        });

        // Cabecera de "Opciones del modo": ícono y nombre del botón activo
        // (el nombre lleva su data-i18n para retraducirse con el idioma)
        const key = activeBtn?.querySelector('[data-i18n]')?.dataset.i18n;
        const name = document.getElementById('modeOptionsName');
        if (name && key) {
            name.dataset.i18n = key;
            name.textContent = t(key);
        }
        const icon = document.getElementById('modeOptionsIcon');
        const btnIcon = activeBtn?.querySelector('i');
        if (icon && btnIcon) icon.className = btnIcon.className;
    }

    /**
     * Actualiza el texto del badge de regla gemela (modo Triangle destroboscópico).
     */
    updateTwinRuleInfo() {
        const info = document.getElementById('twinRuleInfo');
        if (!info || !this.automaton.triangleEngine?.isActive) return;
        const engine = this.automaton.triangleEngine;
        info.textContent = engine.destroboscope
            ? `↔ Twin: regla ${engine._twinRuleNumber}`
            : '';
    }

}

export {SpecialModeUI};