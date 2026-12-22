import {t} from './i18n.js';
import {eventBus, Events} from '../infrastructure/event-bus.js';
import {SpecialEngineManager, WolframDirection} from '../core/engines/special-engine-manager.js';
import {NeighborhoodType, WrapMode} from '../core/neighborhood-calculator.js';
import {SpecialModeUI} from './special-mode-ui.js';
import {RuleController} from './rule-neighborhood-controller.js';
import {fitGridSize, GridGeometry, measureCanvasArea} from './grid-fit.js';
import {CA3DController} from './ca3d-controller.js';
import {LeniaController} from './lenia-controller.js';
import {Lenia3DController} from './lenia3d-controller.js';
import {
    getModePalette,
    langtonColors,
    leniaColors,
    MODE_PALETTES,
    PaletteMode,
    setModePalette
} from '../config/mode-palettes.js';
import {getActivePalette} from '../config/palettes.js';
import {randomElementaryRule, randomHexRule, randomLangtonRule} from '../config/random-rules.js';
import {formatWorld} from '../config/lenia-rules.js';

/**
 * SpecialModeController — Coordinador de los modos especiales del autómata.
 *
 * Responsabilidad: coordinar la activación/desactivación de modos (Wolfram,
 * RD-2D, Triangular, Langton, WireWorld, UW, Generations), leyendo la
 * configuración del DOM y orquestando engines y capa de presentación.
 *
 * La presentación pura (indicadores, paneles, selectores) vive en SpecialModeUI.
 * El acoplamiento a UIController se elimina mediante callbacks inyectados.
 */
class SpecialModeController {
    /**
     * @param {Object}   options
     * @param {CellularAutomaton} options.automaton
     * @param {Function} options.onUpdateHeader          — () => void
     * @param {Function} options.onSyncPlayButton        — () => void
     * @param {Function} options.onShowNotification      — (msg, type, duration) => void
     * @param {Function} [options.onSyncActivityColors]  — (generationsActive: boolean) => void
     * @param {Function} [options.onToggleActivityEffect]— (enabled: boolean) => void
     * @param {Function} [options.onModeChanged]         — () => void, tras activar un modo o
     *   volver al estándar (reajuste del grid a la geometría nueva)
     */
    constructor({
                    automaton,
                    onUpdateHeader,
                    onSyncPlayButton,
                    onShowNotification,
                    onSyncActivityColors = () => {
                    },
                    onToggleActivityEffect = () => {
                    },
                    onModeChanged = () => {
                    }
                }) {
        this.automaton = automaton;
        this._onUpdateHeader = onUpdateHeader;
        this._onSyncPlayButton = onSyncPlayButton;
        this._onShowNotification = onShowNotification;
        this._onSyncActivityColors = onSyncActivityColors;
        this._onToggleActivityEffect = onToggleActivityEffect;
        this._onModeChanged = onModeChanged;

        // Capa de presentación pura — operaciones DOM sin conocimiento de engines
        this._ui = new SpecialModeUI(automaton);

        // Panel del modo 3D (regla, volumen, siembra, vista)
        this._ca3d = new CA3DController({automaton, onUpdateHeader, onShowNotification});

        // Panel de Lenia (especie, regla, mundo, pincel)
        this._lenia = new LeniaController({automaton, onUpdateHeader, onShowNotification});

        // Panel de Lenia 3D (especie, regla, volumen, vista)
        this._lenia3d = new Lenia3DController({automaton, onUpdateHeader, onShowNotification});

        this._cleanups = [];
    }

    bindEvents() {
        // Fila de modos: cada botón activa su modo (Life-like 2D vuelve al estándar)
        document.querySelectorAll('#modeBar .mode-btn[data-mode]').forEach(btn => {
            this._addEventListener(btn, 'click', () => this.selectMode(btn.dataset.mode));
        });

        this._ca3d.bindEvents();
        this._lenia3d.bindEvents();
        this._lenia.bindEvents();
        this._bindModePalettes();

        // Presets Hexagonal
        document.querySelectorAll('.btn-preset[data-hex-birth][data-hex-survival]').forEach(btn => {
            this._addEventListener(btn, 'click', () => {
                const birth = btn.dataset.hexBirth.split('').map(Number);
                const survival = btn.dataset.hexSurvival.split('').map(Number);

                // Sincronizar los campos manuales del sidebar con el preset seleccionado
                const birthInput = document.getElementById('hexBirth');
                const survivalInput = document.getElementById('hexSurvival');
                if (birthInput) birthInput.value = btn.dataset.hexBirth;
                if (survivalInput) survivalInput.value = btn.dataset.hexSurvival;

                if (this.automaton.hexEngine?.isActive) {
                    this.automaton.hexEngine.setRule(birth, survival);
                    this._ui.updateModeIndicator(SpecialEngineManager.MODES.HEXAGONAL);
                    this._onUpdateHeader();
                }
            });
        });

        // Botón "Aplicar Regla" — aplica los valores manuales de hexBirth/hexSurvival
        const applyHexRule = () => {
            if (!this.automaton.hexEngine?.isActive) return;
            const birth = this._readHexBirth();
            const survival = this._readHexSurvival();
            this.automaton.hexEngine.setRule(birth, survival);
            this._ui.updateModeIndicator(SpecialEngineManager.MODES.HEXAGONAL);
            this._onUpdateHeader();
        };
        this._addEventListener(document.getElementById('applyHexRuleBtn'), 'click', applyHexRule);

        // "Aleatoria": B/S al azar en los campos, aplicada
        this._addEventListener(document.getElementById('randomHexRuleBtn'), 'click', () => {
            const {birth, survival} = randomHexRule();
            const birthInput = document.getElementById('hexBirth');
            const survivalInput = document.getElementById('hexSurvival');
            if (birthInput) birthInput.value = birth;
            if (survivalInput) survivalInput.value = survival;
            applyHexRule();
            this._notifyRandomRule(`B${birth}/S${survival}`);
        });

        // Slider de estados: C=2 → modo estándar, C>2 → Generations automático
        const generationsStates = document.getElementById('generationsStates');
        if (generationsStates) {
            this._addEventListener(generationsStates, 'input', () => {
                const v = parseInt(generationsStates.value);
                const display = document.getElementById('generationsStatesDisplay');
                if (display) display.textContent = String(v);
                if (v > 2) {
                    // Marcar "Personalizada" en el selector sin disparar changeRule
                    const sel = document.getElementById('ruleSelector');
                    if (sel && sel.value !== 'custom') sel.value = 'custom';
                    this._activateGenerationsFromUI();
                } else if (this.automaton.specialMode === SpecialEngineManager.MODES.GENERATIONS) {
                    this.deactivateGenerationsMode();
                }
            });
        }
        const langtonRuleInput = document.getElementById('langtonRule');
        if (langtonRuleInput) {
            this._addEventListener(langtonRuleInput, 'change', () => {
                if (this.automaton.langtonEngine?.isActive) {
                    const rule = langtonRuleInput.value.toUpperCase().replace(/[^LRNU]/g, '') || 'RL';
                    langtonRuleInput.value = rule;
                    this._reactivateLangton(rule);
                }
            });
        }

        // Lenia 2D/3D: con Lenia activa cambia de motor; si no, vale para la próxima vez
        const leniaDims = document.getElementById('leniaDims');
        if (leniaDims) {
            this._addEventListener(leniaDims, 'change', () => {
                const M = SpecialEngineManager.MODES;
                const mode = this.automaton.specialMode;
                if (mode === M.LENIA || mode === M.LENIA3D) this.selectMode(M.LENIA);
            });
        }

        // Langton "Aleatoria": la regla escrita (con su muestra de paleta) y la hormiga de nuevo
        this._addEventListener(document.getElementById('langtonRandomRuleBtn'), 'click', () => {
            const rule = randomLangtonRule();
            const input = document.getElementById('langtonRule');
            if (input) input.value = rule;
            this._renderPalettePreview(PaletteMode.LANGTON);
            if (this.automaton.langtonEngine?.isActive) this._reactivateLangton(rule);
            this._notifyRandomRule(rule);
        });

        // Presets Langton
        document.querySelectorAll('.btn-langton-preset[data-rule]').forEach(btn => {
            this._addEventListener(btn, 'click', () => {
                const rule = btn.dataset.rule;
                const input = document.getElementById('langtonRule');
                if (input) input.value = rule;

                if (this.automaton.langtonEngine?.isActive) {
                    this._reactivateLangton(rule);
                }
            });
        });

        // Número de hormigas
        const langtonAntCount = document.getElementById('langtonAntCount');
        if (langtonAntCount) {
            this._addEventListener(langtonAntCount, 'change', () => {
                if (this.automaton.langtonEngine?.isActive) {
                    const rule = document.getElementById('langtonRule')?.value || 'RL';
                    const antCount = parseInt(langtonAntCount.value) || 0;
                    this._reactivateLangton(rule, antCount);
                }
            });
        }

        const destroboscopeToggle = document.getElementById('destroboscopeToggle');
        if (destroboscopeToggle) {
            this._addEventListener(destroboscopeToggle, 'change', () => {
                if (this.automaton.triangleEngine?.isActive) {
                    const checked = destroboscopeToggle.checked;
                    this.automaton.triangleEngine.destroboscope = checked;
                    // Notificar al renderer (desactiva actividad celular bajo destroboscope)
                    this.automaton.renderer?.setConfig('destroboscope', checked);
                    this._ui.updateTwinRuleInfo();
                }
            });
        }

        // Regla Wolfram (slider)
        const wolframRuleInput = document.getElementById('wolframRule');
        if (wolframRuleInput) {
            this._addEventListener(wolframRuleInput, 'input', () => {
                const rule = parseInt(String(wolframRuleInput.value), 10) || 30;
                const display = document.getElementById('wolframRuleDisplay');
                if (display) display.textContent = String(rule);

                if (this.automaton.wolframEngine?.isActive) {
                    this._reactivateWolfram(rule);
                }
            });
        }

        // Dirección Wolfram
        const directionSelect = document.getElementById('wolframDirection');
        if (directionSelect) {
            this._addEventListener(directionSelect, 'change', () => {
                if (this.automaton.wolframEngine?.isActive) {
                    const rule = this.automaton.wolframEngine.ruleNumber;
                    this.automaton.wolframEngine.activate(rule, directionSelect.value);
                    this.automaton.clear();
                    this.automaton.wolframEngine._initializeSeed?.();
                    this.automaton.render();
                }
            });
        }

        // Presets Wolfram y "Aleatoria"
        const setWolframRule = (rule) => {
            const input = document.getElementById('wolframRule');
            const display = document.getElementById('wolframRuleDisplay');
            if (input) input.value = rule;
            if (display) display.textContent = rule.toString();

            if (this.automaton.wolframEngine?.isActive) {
                this._reactivateWolfram(rule, {resetSeed: true});
                this._onShowNotification(t('notif.rule.enabled', {rule}), 'info', 1500);
            }
        };
        document.querySelectorAll('.wolfram-presets .btn-preset[data-rule]').forEach(btn => {
            this._addEventListener(btn, 'click', () => setWolframRule(parseInt(btn.dataset.rule)));
        });
        this._addEventListener(document.getElementById('wolframRandomRuleBtn'), 'click',
            () => setWolframRule(randomElementaryRule()));

        // Regla triangular (slider)
        const triangleRuleInput = document.getElementById('triangleRule');
        if (triangleRuleInput) {
            this._addEventListener(triangleRuleInput, 'input', () => {
                const rule = parseInt(String(triangleRuleInput.value), 10) || 50;
                const display = document.getElementById('triangleRuleDisplay');
                if (display) display.textContent = String(rule);

                if (this.automaton.triangleEngine?.isActive) {
                    this._reactivateTriangle(rule);
                }
            });
        }

        // Presets triangulares y "Aleatoria"
        const setTriangleRule = (rule) => {
            const input = document.getElementById('triangleRule');
            const display = document.getElementById('triangleRuleDisplay');
            if (input) input.value = rule;
            if (display) display.textContent = rule.toString();

            if (this.automaton.triangleEngine?.isActive) {
                this._reactivateTriangle(rule, {reset: true});
                this._onShowNotification(t('notif.rule.enabled', {rule}), 'info', 1500);
            }
        };
        document.querySelectorAll('.btn-preset[data-triangle-rule]').forEach(btn => {
            this._addEventListener(btn, 'click', () => setTriangleRule(parseInt(btn.dataset.triangleRule)));
        });
        this._addEventListener(document.getElementById('triangleRandomRuleBtn'), 'click',
            () => setTriangleRule(randomElementaryRule()));
    }

    /** Aviso de la regla que salió del botón "Aleatoria". */
    _notifyRandomRule(rule) {
        this._onShowNotification(t('notif.rule.enabled', {rule}), 'info', 2000);
    }

    // =========================================
    // PALETAS PROPIAS (WireWorld, RD-2D, Langton)
    // =========================================

    /** Selectores de paleta de los paneles de WireWorld, RD-2D y Langton. */
    _bindModePalettes() {
        for (const mode of Object.values(PaletteMode)) {
            const select = document.getElementById(`${mode}Palette`);
            if (!select) continue;
            select.replaceChildren(...MODE_PALETTES[mode].map(p => {
                const o = new Option(t(`palette.${p.id}`), p.id);
                o.dataset.i18n = `palette.${p.id}`;
                return o;
            }));
            select.value = getModePalette(mode).id;
            this._addEventListener(select, 'change', () => {
                setModePalette(mode, select.value);
                const engine = {
                    [PaletteMode.WIREWORLD]: this.automaton.wireworldEngine,
                    [PaletteMode.RD2D]: this.automaton.rd2dEngine,
                    [PaletteMode.LANGTON]: this.automaton.langtonEngine,
                    [PaletteMode.LENIA]: this.automaton.lenia3dEngine ?? this.automaton.leniaEngine,
                }[mode];
                if (engine?.isActive) {
                    // El renderer de Lenia 3D lee la paleta en cada render
                    engine.applyPalette?.();
                    this.automaton.render();
                    // La leyenda de WireWorld en la cabecera lleva los colores
                    if (mode === PaletteMode.WIREWORLD) this._onUpdateHeader();
                }
                this._renderPalettePreview(mode);
            });
            this._renderPalettePreview(mode);
        }
        // La muestra de Langton sigue a la regla escrita, aunque el modo no esté activo
        this._addEventListener(document.getElementById('langtonRule'), 'input',
            () => this._renderPalettePreview(PaletteMode.LANGTON));
    }

    /**
     * Muestra de la paleta del modo: un recuadro por estado con su color.
     * WireWorld: cabeza, cola, conductor; RD-2D: 1–4 fronteras; Langton: un
     * estado por letra de la regla (el 0 es el fondo y no se muestra). Lenia:
     * la rampa continua de 0 a 1, en una barra.
     */
    _renderPalettePreview(mode) {
        const box = document.getElementById(`${mode}PalettePreview`);
        if (!box) return;
        const chip = (color, text, i18nKey = null) => {
            const el = document.createElement('span');
            el.className = 'mode-palette-chip';
            el.style.background = color;
            el.textContent = i18nKey ? t(i18nKey) : text;
            if (i18nKey) el.dataset.i18n = i18nKey;   // se retraduce con el idioma
            return el;
        };
        const p = getModePalette(mode);
        let chips;
        if (mode === PaletteMode.LENIA) {
            const ramp = leniaColors();
            const bar = chip(`linear-gradient(to right, ${ramp.filter((_, i) => i % 32 === 0 || i === 255).join(', ')})`, '');
            bar.classList.add('mode-palette-ramp');
            chips = [bar];
        } else if (mode === PaletteMode.WIREWORLD) {
            chips = [chip(p.head, '', 'wireworld.head'), chip(p.tail, '', 'wireworld.tail'),
                chip(p.conductor, '', 'wireworld.conductor')];
        } else if (mode === PaletteMode.RD2D) {
            chips = p.borders.map((c, i) => chip(c, String(i + 1)));
        } else {
            const input = document.getElementById('langtonRule');
            const rule = (input?.value.toUpperCase().replace(/[^LRNU]/g, '') || 'RL');
            // Con el arcoíris y 2 colores el estado 1 es el color Vivo de la paleta general
            const colors = langtonColors(rule.length - 1).map(c => c ?? getActivePalette().alive);
            chips = colors.map((c, i) => chip(c, rule[i + 1]));
        }
        box.replaceChildren(...chips);
    }

    // =========================================
    // ACTIVACIÓN / DESACTIVACIÓN
    // =========================================

    /**
     * Activa un modo desde la fila de modos, con la configuración de su panel.
     * 'standard' vuelve a Life-like 2D (estándar o Generations según C); elegir
     * el modo que ya está activo no hace nada. Ignora clics mientras un modo
     * se está cargando (import() dinámico). 'lenia' es la de 2D o la de 3D según el
     * selector de su panel.
     * @param {string} mode — SpecialEngineManager.MODES.X
     */
    async selectMode(mode) {
        const M = SpecialEngineManager.MODES;
        const current = this.automaton.specialMode ?? M.STANDARD;
        if (mode === M.LENIA && this._leniaDims() === '3') mode = M.LENIA3D;
        const currentIsLifeLike = current === M.STANDARD || current === M.GENERATIONS;
        if (this._switching || mode === current || (mode === M.STANDARD && currentIsLifeLike)) return;

        this._switching = true;
        try {
            switch (mode) {
                case M.STANDARD:
                    return await this._leaveCurrentMode(current);
                case M.WOLFRAM: {
                    const rule = parseInt(document.getElementById('wolframRule')?.value) || 30;
                    const direction = document.getElementById('wolframDirection')?.value || WolframDirection.VERTICAL;
                    return await this.activateWolframMode(rule, direction);
                }
                case M.RD2D:
                    return await this.activateRD2DMode();
                case M.TRIANGLE:
                    return await this.activateTriangleMode(parseInt(document.getElementById('triangleRule')?.value) || 50);
                case M.HEXAGONAL:
                    return await this.activateHexMode();
                case M.ULAM_WARBURTON:
                    return await this.activateUWMode();
                case M.LANGTON: {
                    const rule = document.getElementById('langtonRule')?.value || 'RL';
                    const antCount = parseInt(document.getElementById('langtonAntCount')?.value) || 0;
                    return await this.activateLangtonMode(rule, antCount);
                }
                case M.WIREWORLD:
                    return await this.activateWireworldMode();
                case M.LENIA:
                    return await this.activateLeniaMode();
                case M.LENIA3D:
                    return await this.activateLenia3DMode();
                case M.CA3D:
                    return await this.activateCA3DMode();
            }
        } finally {
            this._switching = false;
            this._syncLeniaDims();
        }
    }

    /** Dimensión elegida en el panel de Lenia: '2' o '3'. */
    _leniaDims() {
        return document.getElementById('leniaDims')?.value ?? '2';
    }

    /**
     * El selector 2D/3D muestra la Lenia que quedó activa: si se tocó durante una carga
     * (se ignora) o si falló la activación. En otros modos conserva lo elegido.
     */
    _syncLeniaDims() {
        const M = SpecialEngineManager.MODES;
        const mode = this.automaton.specialMode;
        const select = document.getElementById('leniaDims');
        if (select && (mode === M.LENIA || mode === M.LENIA3D)) select.value = mode === M.LENIA3D ? '3' : '2';
    }

    /**
     * Vuelve a Life-like 2D con la desactivación propia del modo saliente:
     * Triangle y Hex dejan el grid rectangular vacío (su contenido no tiene
     * equivalente) y los de volumen reinician la generación.
     */
    _leaveCurrentMode(current) {
        const M = SpecialEngineManager.MODES;
        if (current === M.TRIANGLE) return this.deactivateTriangleMode();
        if (current === M.HEXAGONAL) return this.deactivateHexMode();
        if (current === M.CA3D) return this.deactivateCA3DMode();
        if (current === M.LENIA3D) return this.deactivateLenia3DMode();
        return this._returnToStandard();
    }

    async activateWolframMode(rule = 30, direction = WolframDirection.VERTICAL) {
        if (!this.automaton?.grid) {
            this._onShowNotification(t('notif.automata.error'), 'warning', 3000);
            return;
        }
        try {
            await this._prepareEngine(SpecialEngineManager.MODES.WOLFRAM);

            this._ui.toggleWolframControls(true);
            this._ui.setModeSelectors(true);

            this.automaton.wolframEngine.activate(rule, direction);

            // Sincronizar slider y display con la regla real del engine.
            // Necesario al llegar desde otro modo: el slider puede estar vacío
            // o con un valor stale, lo que mostraría NaN en el display.
            // Se usa ruleNumber del engine (ya clampeado 0-255) como fuente de verdad.
            const actualRule = this.automaton.wolframEngine.ruleNumber;
            const ruleInput = document.getElementById('wolframRule');
            const ruleDisplay = document.getElementById('wolframRuleDisplay');
            if (ruleInput) ruleInput.value = actualRule;
            if (ruleDisplay) ruleDisplay.textContent = String(actualRule);

            this._finalizeActivation(SpecialEngineManager.MODES.WOLFRAM, t('notif.wolfram.enabled', {rule: actualRule}));
        } catch (error) {
            console.error('Error cargando WolframEngine:', error);
            this._onShowNotification(t('notif.wolfram.error'), 'warning', 3000);
        }
    }

    deactivateWolframMode() {
        return this._returnToStandard();
    }

    async activateRD2DMode() {
        try {
            await this._prepareEngine(SpecialEngineManager.MODES.RD2D);

            this._ui.toggleRD2DControls(true);
            this._ui.setModeSelectors(true, NeighborhoodType.NEUMANN);

            this.automaton.rd2dEngine.activate();
            this._finalizeActivation(SpecialEngineManager.MODES.RD2D, t('notif.rd2d.enabled'));
        } catch (error) {
            console.error('Error cargando RD2DEngine:', error);
            this._onShowNotification(t('notif.rd2d.error'), 'warning', 3000);
        }
    }

    deactivateRD2DMode() {
        return this._returnToStandard();
    }

    /**
     * Deriva el booleano de envoltura para Triangle/Hex desde #wrapModeSelect.
     * Estos motores manejan un wrap binario (toroidal vs paredes): cualquier modo
     * de envoltura del selector cuenta como toroidal y solo 'Plano' (none) = paredes.
     * Default true si el selector no está (comportamiento previo al selector de 4 modos).
     * @returns {boolean}
     */
    _readWrapEnabled() {
        const select = document.getElementById('wrapModeSelect');
        return select ? select.value !== WrapMode.NONE : true;
    }

    async activateTriangleMode(rule = 50) {
        if (!this.automaton?.grid) {
            this._onShowNotification(t('notif.automata.error'), 'warning', 3000);
            return;
        }
        try {
            await this._prepareEngine(SpecialEngineManager.MODES.TRIANGLE);

            // Limpiar el grid completo con las dimensiones reales (rectangular).
            // gridSize = max(w,h) dejaría filas/columnas sin limpiar en grids no cuadrados.
            const gw = this.automaton.gridWidth;
            const gh = this.automaton.gridHeight;
            for (let x = 0; x < gw; x++) {
                for (let y = 0; y < gh; y++) {
                    this.automaton.grid[x][y] = 0;
                }
            }

            this._ui.toggleTriangleControls(true);
            this._ui.setModeSelectors(true);

            const wrap = this._readWrapEnabled();

            this.automaton.triangleEngine.activate({rule, wrap});

            if (this.automaton.triangleEngine.gridManager) {
                this.automaton._setRendererGridManager(this.automaton.triangleEngine.gridManager);
            }

            this.automaton.triangleEngine._initializeFromAutomaton();
            this.automaton.triangleEngine.initialized = true;

            const destroboscopeToggle = document.getElementById('destroboscopeToggle');
            if (destroboscopeToggle) {
                this.automaton.triangleEngine.destroboscope = destroboscopeToggle.checked;
                // El renderer también: con destroboscopio no hay colores de actividad
                if (destroboscopeToggle.checked) this.automaton.renderer?.setConfig('destroboscope', true);
            }
            this._ui.updateTwinRuleInfo();

            this.automaton._markAllDirty();
            this._finalizeActivation(SpecialEngineManager.MODES.TRIANGLE, t('notif.triangle.enabled', {rule}), true);
        } catch (error) {
            console.error('Error cargando TriangleEngine:', error);
            this._onShowNotification(t('notif.triangle.error'), 'warning', 3000);
            this.deactivateTriangleMode();
        }
    }

    deactivateTriangleMode() {
        this.automaton.specialMode = null;
        this.automaton.generation = 0;

        // Limpiar el grid completo con las dimensiones reales (rectangular).
        const gw = this.automaton.gridWidth;
        const gh = this.automaton.gridHeight;
        for (let x = 0; x < gw; x++) {
            for (let y = 0; y < gh; y++) {
                this.automaton.grid[x][y] = 0;
            }
        }

        this.automaton._markAllDirty();
        return this._returnToStandard();
    }

    /**
     * Activa el modo 3D: volumen propio con su regla S/B/C/N, dibujado por
     * VolumeWebGL2Renderer en lugar del grid 2D (que queda intacto debajo).
     */
    async activateCA3DMode() {
        let rule;
        try {
            rule = this._ca3d.readRule();
        } catch (e) {
            this._onShowNotification(t('notif.rule.error', {message: this._ca3d.ruleErrorMessage(e)}), 'warning', 3000);
            return;
        }
        try {
            await this._prepareEngine(SpecialEngineManager.MODES.CA3D);

            this._ui.toggleCA3DControls(true);
            this._ui.setModeSelectors(true);
            document.body.classList.add('mode-3d');

            this._ca3d.start(rule);
            this._finalizeActivation(SpecialEngineManager.MODES.CA3D, t('notif.ca3d.enabled', {rule: rule.text}), true);
        } catch (error) {
            console.error('Error cargando el modo 3D:', error);
            this._onShowNotification(t('notif.ca3d.error'), 'warning', 3000);
            this.deactivateCA3DMode();
        }
    }

    /**
     * Descarga las especies del panel (2D o 3D) y comprueba que haya con qué arrancar:
     * una especie o una regla escrita válida.
     * @param {LeniaController|Lenia3DController} panel
     * @returns {Promise<boolean>}
     */
    async _loadLeniaSpecies(panel) {
        try {
            await panel.loadSpecies();
        } catch (error) {
            // Sin especies (sin red): sigue con la regla escrita
            console.error('Especies de Lenia:', error);
            this._onShowNotification(t('notif.lenia.species.error'), 'warning', 3000);
        }
        if (panel.hasSpecies()) return true;
        try {
            panel.readRule();
            return true;
        } catch (e) {
            this._onShowNotification(t('notif.rule.error', {message: panel.ruleErrorMessage(e)}), 'warning', 3000);
            return false;
        }
    }

    /**
     * Activa Lenia: mundo continuo n × n sobre el grid rectangular, con la especie
     * o la regla del panel. Las especies se descargan la primera vez.
     */
    async activateLeniaMode() {
        if (!await this._loadLeniaSpecies(this._lenia)) return;
        try {
            await this._prepareEngine(SpecialEngineManager.MODES.LENIA);

            this._ui.toggleLeniaControls(true);
            this._ui.setModeSelectors(true);
            // Antes de start(): el CSS oculta la barra de patrones y el zoom se elige
            // sobre el área que queda
            document.body.dataset.mode = SpecialEngineManager.MODES.LENIA;
            document.body.dataset.engine = SpecialEngineManager.MODES.LENIA;

            this._lenia.start();
            const info = this.automaton.leniaEngine.getInfo();
            this._finalizeActivation(SpecialEngineManager.MODES.LENIA, t('notif.lenia.enabled', {size: formatWorld(info)}));
        } catch (error) {
            console.error('Error cargando Lenia:', error);
            this._onShowNotification(t('notif.lenia.error'), 'warning', 3000);
            this._returnToStandard();
        }
    }

    /**
     * Activa Lenia 3D: cubo toroidal con la especie o la regla del panel, calculado en
     * un worker y dibujado por Lenia3DRenderer en lugar del grid 2D.
     */
    async activateLenia3DMode() {
        if (!await this._loadLeniaSpecies(this._lenia3d)) return;
        try {
            await this._prepareEngine(SpecialEngineManager.MODES.LENIA3D);

            this._ui.toggleLenia3DControls(true);
            this._ui.setModeSelectors(true);
            document.body.classList.add('mode-3d');

            this._lenia3d.start();
            const {size} = this.automaton.lenia3dEngine.getInfo();
            this._finalizeActivation(SpecialEngineManager.MODES.LENIA3D, t('notif.lenia.enabled', {size: `${size}³`}), true);
        } catch (error) {
            console.error('Error cargando Lenia 3D:', error);
            this._onShowNotification(t('notif.lenia3d.error'), 'warning', 3000);
            // Que el botón Lenia no insista con el 3D (p. ej. sin WebGL2)
            const dims = document.getElementById('leniaDims');
            if (dims) dims.value = '2';
            await this.deactivateLenia3DMode();
        }
    }

    deactivateLenia3DMode() {
        this.automaton.generation = 0;
        return this._returnToStandard();
    }

    /** G en el modo 3D: borde de las celdas. */
    toggleCA3DBorders() {
        this._ca3d.toggleBorders();
    }

    deactivateCA3DMode() {
        this.automaton.generation = 0;
        return this._returnToStandard();
    }

    // =========================================
    // CONTROLES VISUALES DE MODO
    // =========================================

    async activateLangtonMode(rule = 'RL', antCount = 0) {
        try {
            await this._prepareEngine(SpecialEngineManager.MODES.LANGTON);

            this._ui.toggleLangtonControls(true);
            this._ui.setModeSelectors(true);

            this.automaton.langtonEngine.activate({rule, antCount});
            this._finalizeActivation(SpecialEngineManager.MODES.LANGTON, t('notif.langton.enabled'));
        } catch (error) {
            console.error('Error cargando LangtonEngine:', error);
            this._onShowNotification(t('notif.langton.error'), 'warning', 3000);
        }
    }

    deactivateLangtonMode() {
        return this._returnToStandard();
    }

    async activateWireworldMode() {
        try {
            await this._prepareEngine(SpecialEngineManager.MODES.WIREWORLD);

            this._ui.toggleWireworldControls(true);
            this._ui.setModeSelectors(true, NeighborhoodType.MOORE);

            this.automaton.wireworldEngine.activate();
            this._finalizeActivation(SpecialEngineManager.MODES.WIREWORLD, t('notif.wireworld.enabled'));
        } catch (error) {
            console.error('Error cargando WireWorldEngine:', error);
            this._onShowNotification(t('notif.wireworld.error'), 'warning', 3000);
        }
    }

    deactivateWireworldMode() {
        return this._returnToStandard();
    }

    /**
     * Lee B, S y C del DOM y activa el motor de Generaciones.
     * Llamado tanto desde el slider (C>2) como desde applyCustomRule.
     * @private
     */
    _activateGenerationsFromUI() {
        const numStates = parseInt(document.getElementById('generationsStates')?.value) || 3;
        try {
            const parsed = RuleController.readRuleFields();
            this.activateGenerationsMode(parsed.birth, parsed.survival, numStates);
        } catch (e) {
            this._onShowNotification(t('notif.rule.error', {message: RuleController.errorMessage(e)}), 'warning', 3000);
        }
    }

    async activateGenerationsMode(birth, survival, numStates) {
        try {
            await this._prepareEngine(SpecialEngineManager.MODES.GENERATIONS);

            // En Generations el ruleSelector permanece habilitado: permite cambiar
            // la regla B/S base seleccionando una predefinida del dropdown.
            this._ui.setModeSelectors(true);
            document.getElementById('ruleSelector').disabled = false;

            this.automaton.generationsEngine.activate({birth, survival, numStates});
            this._finalizeActivation(
                SpecialEngineManager.MODES.GENERATIONS,
                t('notif.generations.enabled', {rule: `B${birth.join('')}/S${survival.join('')}/C${numStates}`})
            );
            // Mostrar siempre el bloque de colores (independiente del toggle de actividad)
            // y conmutar sus swatches al modo Generations
            const colorsBlock = document.getElementById('activityColors');
            if (colorsBlock) colorsBlock.style.display = '';
            this._onSyncActivityColors(true);
            // El efecto de actividad binario se apaga al entrar a Generations (usa su
            // propia paleta por estado). Va en el camino de éxito —y no en el handler
            // de UI— para que ambas vías de entrada (slider y dropdown) sean simétricas
            // y no se desactive si la activación falla.
            this._onToggleActivityEffect(false);
        } catch (error) {
            console.error('Error cargando GenerationsEngine:', error);
            this._onShowNotification(t('notif.generations.error'), 'warning', 3000);
        }
    }

    deactivateGenerationsMode() {
        this.automaton.generationsEngine?.deactivate();
        this._restoreBinaryColors();
        return this._returnToStandard();
    }

    /** Al dejar Generations: swatches binarios y efecto de actividad, que apagó al entrar. */
    _restoreBinaryColors() {
        this._onSyncActivityColors(false);
        this._onToggleActivityEffect(true);
    }

    async activateUWMode() {
        try {
            await this._prepareEngine(SpecialEngineManager.MODES.ULAM_WARBURTON);

            this._ui.setModeSelectors(true, NeighborhoodType.NEUMANN);

            this.automaton.uwEngine.activate();
            this._finalizeActivation(SpecialEngineManager.MODES.ULAM_WARBURTON, t('notif.uw.enabled'));
        } catch (error) {
            console.error('Error cargando UlamWarburtonEngine:', error);
            this._onShowNotification(t('notif.uw.error'), 'warning', 3000);
        }
    }

    deactivateUWMode() {
        return this._returnToStandard();
    }

    // =========================================
    // PRIVADOS
    // =========================================

    /**
     * Prepara el motor: detiene la simulación, desactiva el resto de modos
     * e inicializa el engine indicado. Patrón común al inicio de todo activateXMode().
     * @param {string} mode — SpecialEngineManager.MODES.X
     */
    async _prepareEngine(mode) {
        this._stopIfRunning();
        this._deactivateAllModes(mode);
        await this.automaton._initSpecialEngine(mode);
    }

    /**
     * Finaliza la activación de un modo: render, header, indicador, notificación y play.
     * Patrón común al final de todo activateXMode().
     * @param {string} mode       — SpecialEngineManager.MODES.X
     * @param {string} successMsg — texto de notificación de éxito
     * @param {boolean} skipResize — true para modos con renderer propio (Triangle)
     *   que no usan resizeCanvas/reGrid sino markAllDirty
     */
    _finalizeActivation(mode, successMsg, skipResize = false) {
        if (!skipResize) {
            this.automaton._resetRendererCanvas();
            this.automaton._reGrid();
        }
        this.automaton.render();
        this._refreshStatsIfNeeded();
        this._onUpdateHeader();
        this._ui.updateModeIndicator(mode);
        this._onShowNotification(successMsg, 'info', 2000);
        this._onSyncPlayButton();
        this._onModeChanged();
        // Todo cambio de modo pasa por acá o por _returnToStandard: el cursor del canvas
        // (hormiga, rayo) depende del modo activo, también al saltar de un modo a otro
        eventBus.emit(Events.AUTOMATON_MODE_CHANGED, {mode});
    }

    /**
     * Desactiva todos los modos especiales y regresa al modo estándar.
     * Centraliza el patrón común de los métodos deactivateXMode(). Solo espera
     * (carga del motor) si el slider de estados lleva a Generations.
     */
    async _returnToStandard() {
        this._stopIfRunning();
        this._deactivateAllModes(SpecialEngineManager.MODES.STANDARD);

        // Limpiar el modo especial DESPUÉS de desactivar todos los engines
        this.automaton.specialMode = null;

        this.automaton._reGrid();
        this.automaton.render();

        // Con el slider de estados en C > 2 el Life-like 2D es Generations: se reactiva
        // con la regla del panel (su activación avisa y refresca la UI)
        const numStates = parseInt(document.getElementById('generationsStates')?.value) || 2;
        if (numStates > 2) {
            let rule = null;
            try {
                rule = RuleController.readRuleFields();
            } catch {
                // Regla ilegible: queda el estándar
            }
            if (rule) {
                this._refreshStatsAfterSwitch = true;
                await this.activateGenerationsMode(rule.birth, rule.survival, numStates);
                return;
            }
        }

        this._ui.updateModeIndicator(SpecialEngineManager.MODES.STANDARD);
        this._onShowNotification(t('notif.standard.enabled'), 'info', 2000);
        this._refreshStatsIfNeeded();
        this._onUpdateHeader();
        this._onSyncPlayButton();
        this._onModeChanged();
        eventBus.emit(Events.AUTOMATON_MODE_CHANGED,
            {mode: this.automaton.specialMode ?? SpecialEngineManager.MODES.STANDARD});
    }

    /** Recuenta la población al dejar un modo cuyo conteo no es el del grid (3D). */
    _refreshStatsIfNeeded() {
        if (!this._refreshStatsAfterSwitch) return;
        this._refreshStatsAfterSwitch = false;
        this.automaton.updateStats();
    }

    /**
     * Desactiva todos los modos especiales excepto el indicado.
     * Llamada al inicio de cada activateXMode() y deactivateXMode().
     * Cuando exceptMode === 'standard' desactiva absolutamente todos.
     *
     * Responsabilidades:
     *  - Ocultar su panel de controles
     *  - Deactivate del engine
     *  - Restaurar ruleSelector y neighborhoodType al estado neutro
     */
    _deactivateAllModes(exceptMode) {
        const modes = [
            {
                name: SpecialEngineManager.MODES.WOLFRAM,
                hideControls: () => this._ui.toggleWolframControls(false),
                deactivate: () => this.automaton.wolframEngine?.deactivate()
            },
            {
                name: SpecialEngineManager.MODES.RD2D,
                hideControls: () => this._ui.toggleRD2DControls(false),
                deactivate: () => this.automaton.rd2dEngine?.deactivate()
            },
            {
                name: SpecialEngineManager.MODES.TRIANGLE,
                hideControls: () => this._ui.toggleTriangleControls(false),
                deactivate: () => this._deactivateTriangleEngine()
            },
            {
                name: SpecialEngineManager.MODES.HEXAGONAL,
                hideControls: () => this._ui.toggleHexControls(false),
                deactivate: () => this._deactivateHexEngine()
            },
            {
                name: SpecialEngineManager.MODES.ULAM_WARBURTON,
                hideControls: () => {
                },  // sin panel propio
                deactivate: () => this.automaton.uwEngine?.deactivate()
            },
            {
                name: SpecialEngineManager.MODES.LANGTON,
                hideControls: () => this._ui.toggleLangtonControls(false),
                deactivate: () => this.automaton.langtonEngine?.deactivate()
            },
            {
                name: SpecialEngineManager.MODES.WIREWORLD,
                hideControls: () => this._ui.toggleWireworldControls(false),
                deactivate: () => this.automaton.wireworldEngine?.deactivate()
            },
            {
                name: SpecialEngineManager.MODES.LENIA,
                hideControls: () => this._ui.toggleLeniaControls(false),
                deactivate: () => {
                    if (this.automaton.leniaEngine?.isActive) {
                        this.automaton.leniaEngine.deactivate();
                        // La población a la vista es la masa: el modo entrante la recuenta
                        this._refreshStatsAfterSwitch = true;
                    }
                    // También si la activación falló a mitad (no-op si no se guardó tamaño)
                    this._lenia.restoreGrid();
                }
            },
            {
                name: SpecialEngineManager.MODES.LENIA3D,
                hideControls: () => {
                    this._ui.toggleLenia3DControls(false);
                    document.body.classList.remove('mode-3d');
                },
                deactivate: () => {
                    if (this.automaton.lenia3dEngine) this._refreshStatsAfterSwitch = true;
                    this.automaton._engineManager.deactivateLenia3D();
                }
            },
            {
                name: SpecialEngineManager.MODES.CA3D,
                hideControls: () => {
                    this._ui.toggleCA3DControls(false);
                    document.body.classList.remove('mode-3d');
                },
                deactivate: () => {
                    // La población a la vista es la del volumen: el modo entrante la recuenta
                    if (this.automaton.ca3dEngine) this._refreshStatsAfterSwitch = true;
                    this.automaton._engineManager.deactivateCA3D();
                }
            },
            {
                name: SpecialEngineManager.MODES.GENERATIONS,
                hideControls: () => {
                },
                deactivate: () => {
                    if (!this.automaton.generationsEngine?.isActive) return;
                    this.automaton.generationsEngine.deactivate();
                    this._restoreBinaryColors();
                }
            }
        ];

        for (const mode of modes) {
            if (mode.name === exceptMode) continue;

            // Estándar y Generations son ambos Life-like 2D: pasar de uno al otro
            // no desactiva nada acá (lo resuelven activateGenerationsMode y compañía)
            const isStandardLike = exceptMode === SpecialEngineManager.MODES.GENERATIONS ||
                exceptMode === SpecialEngineManager.MODES.STANDARD;
            const isCurrentStandardLike = mode.name === SpecialEngineManager.MODES.GENERATIONS ||
                mode.name === SpecialEngineManager.MODES.STANDARD;

            if (isStandardLike && isCurrentStandardLike) continue;

            mode.hideControls();
            mode.deactivate();
        }

        // Restaurar selectores compartidos al estado neutro.
        // El modo entrante los reconfigurará según sus necesidades.
        this._ui.setModeSelectors(false, NeighborhoodType.MOORE);
    }

    /**
     * Limpia el engine triangular y restaura el renderer/core estándar.
     * Extraído para evitar duplicación entre _deactivateAllModes y deactivateTriangleMode.
     */
    /**
     * Limpia el engine triangular y restaura el renderer/core estándar.
     * Delegado a SpecialEngineManager.deactivateTriangle() para centralizar
     * la lógica de desactivación lejos del controlador UI.
     */
    _deactivateTriangleEngine() {
        this.automaton._engineManager.deactivateTriangle();
    }

    _deactivateHexEngine() {
        this.automaton._engineManager.deactivateHex();
    }

    // ─── Modo Hexagonal ───────────────────────────────────────────────────

    /**
     * Activa el modo hexagonal con la regla B/S leída del DOM.
     */
    async activateHexMode() {
        if (!this.automaton?.grid) {
            this._onShowNotification(t('notif.automata.error'), 'warning', 3000);
            return;
        }
        try {
            await this._prepareEngine(SpecialEngineManager.MODES.HEXAGONAL);

            this._ui.toggleHexControls(true);
            this._ui.setModeSelectors(true);

            const birth = this._readHexBirth();
            const survival = this._readHexSurvival();
            const wrap = this._readWrapEnabled();
            const cs = this.automaton.cellSize;   // ya fue ajustado por special-engine-manager

            // Dimensiones del grid hex: las que ocupan el área disponible del canvas
            const area = measureCanvasArea() ?? {w: 400, h: 400};
            const {width: hexCols, height: hexRows} = fitGridSize(area, cs, GridGeometry.HEX);

            // 1. Activar el engine: crea un HexGridManager del tamaño del grid rectangular actual
            this.automaton.hexEngine.activate({birth, survival, wrap});

            // 2. Redimensionar el gridManager propio del engine al tamaño hex calculado.
            //    Evita llamar automaton.resizeGrid() que: a) dispara renderer.resize(gw,gh,cs)
            //    con la firma incorrecta, b) emite eventos de resize que interfieren, y
            //    c) no tiene sentido porque el grid rectangular y el hex son estructuras separadas.
            this.automaton.hexEngine.gridManager.resize(hexCols, hexRows);
            this.automaton.hexEngine._newGrid = Array.from(
                {length: hexCols}, () => new Uint8Array(hexRows)
            );

            // 3. Inicializar desde el estado actual del grid rectangular (copia lo que cabe)
            this.automaton.hexEngine._initializeFromAutomaton();
            this.automaton.hexEngine.initialized = true;

            // 4. Conectar HexRenderer con el HexGridManager del engine.
            //    setGridManager() llama _resizeCanvas() → dimensiona el canvas exacto,
            //    después rellena el fondo y fuerza _isFirstRender = true.
            const hexRenderer = this.automaton._engineManager._getRenderer();
            hexRenderer.setGridManager(this.automaton.hexEngine.gridManager);

            // Resetear contadores de generación tanto del engine como del autómata
            this.automaton.hexEngine.generation = 0;
            this.automaton.generation = 0;

            const ruleStr = `B${birth.join('')}/S${survival.join('')}`;
            this._finalizeActivation(
                SpecialEngineManager.MODES.HEXAGONAL,
                t('notif.hex.enabled', {rule: ruleStr}),
                true   // skipResize — renderer propio
            );
        } catch (error) {
            console.error('Error cargando HexEngine:', error);
            this._onShowNotification(t('notif.hex.error'), 'warning', 3000);
            this.deactivateHexMode();
        }
    }

    deactivateHexMode() {
        this.automaton.specialMode = null;
        this.automaton.generation = 0;
        const gw = this.automaton.gridWidth;
        const gh = this.automaton.gridHeight;
        for (let x = 0; x < gw; x++)
            for (let y = 0; y < gh; y++)
                this.automaton.grid[x][y] = 0;
        this.automaton._markAllDirty();
        return this._returnToStandard();
    }

    /** Lee los valores de birth del DOM hexagonal */
    _readHexBirth() {
        const val = document.getElementById('hexBirth')?.value ?? '2';
        return [...new Set(val.split('').map(Number).filter(n => n >= 0 && n <= 6))].sort((a, b) => a - b);
    }

    /** Lee los valores de survival del DOM hexagonal */
    _readHexSurvival() {
        const val = document.getElementById('hexSurvival')?.value ?? '34';
        return [...new Set(val.split('').map(Number).filter(n => n >= 0 && n <= 6))].sort((a, b) => a - b);
    }

    /**
     * Reactiva el engine de Langton con la regla/hormigas actuales.
     * Patrón común al input de regla, presets y contador de hormigas.
     * @param {string} rule
     * @param {number} [antCount=0] — si se omite lee el valor del DOM
     */
    _reactivateLangton(rule, antCount = 0) {
        this._stopIfRunning();
        const count = antCount || parseInt(document.getElementById('langtonAntCount')?.value) || 0;
        this.automaton.langtonEngine.activate({rule, antCount: count});
        this._renderPalettePreview(PaletteMode.LANGTON);
        this._ui.updateModeIndicator(SpecialEngineManager.MODES.LANGTON);
        this._onUpdateHeader();
        this._onSyncPlayButton();
    }

    /**
     * Reactiva el engine Wolfram con la regla indicada.
     * @param {number}  rule
     * @param {Object}  [opts]
     * @param {boolean} [opts.resetSeed=false] — si true limpia el grid y reinicia la semilla
     */
    _reactivateWolfram(rule, {resetSeed = false} = {}) {
        this._stopIfRunning();
        const direction = this.automaton.wolframEngine.direction;
        this.automaton.wolframEngine.activate(rule, direction);
        if (resetSeed) {
            this.automaton.clear();
            this.automaton.wolframEngine._initializeSeed();
            this.automaton.render();
        }
        this._onUpdateHeader();
        this._onSyncPlayButton();
    }

    /**
     * Reactiva el engine Triangle con la regla indicada.
     * @param {number}  rule
     * @param {Object}  [opts]
     * @param {boolean} [opts.reset=false] — si true llama reset() y render() tras activate
     */
    _reactivateTriangle(rule, {reset = false} = {}) {
        this._stopIfRunning();
        const engine = this.automaton.triangleEngine;
        engine.activate({rule, wrap: engine.wrapEdges});
        if (reset) {
            engine.reset();
            this.automaton.render();
        }
        this._ui.updateTwinRuleInfo();
        this._onUpdateHeader();
        this._onSyncPlayButton();
    }

    _stopIfRunning() {
        if (this.automaton.isRunning) {
            this.automaton.stop();
            eventBus.emit(Events.AUTOMATON_RUNNING_CHANGED, {isRunning: false});
        }
    }

    _addEventListener(target, event, handler) {
        target.addEventListener(event, handler);
        this._cleanups.push(() => target.removeEventListener(event, handler));
    }

    destroy() {
        this._cleanups.forEach(fn => {
            try {
                fn();
            } catch (e) {
            }
        });
        this._cleanups = [];
        this._ca3d?.destroy();
        this._ca3d = null;
        this._lenia?.destroy();
        this._lenia = null;
        this._lenia3d?.destroy();
        this._lenia3d = null;
        this.automaton = null;
    }
}

export {SpecialModeController};