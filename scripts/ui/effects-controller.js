import {t} from './i18n.js';
import {
    CUSTOM_PALETTE_ID,
    getActivePalette,
    markActivePaletteCustom,
    PALETTES,
    setActiveColor,
    setActivePalette
} from '../config/palettes.js';

/** Swatches binarios: id del input, id del swatch, clave en la paleta y propiedad del renderer. */
const BINARY_SWATCHES = Object.freeze([
    {id: 'colorDead', swatchId: 'swatchDead', key: 'dead', prop: 'colorDead'},
    {id: 'colorBorn', swatchId: 'swatchBorn', key: 'born', prop: 'colorBorn'},
    {id: 'colorAlive', swatchId: 'swatchAlive', key: 'alive', prop: 'colorAlive'},
    {id: 'colorDying', swatchId: 'swatchDying', key: 'dying', prop: 'colorDying'},
]);

/**
 * EffectsController — Gestión del efecto de actividad y el área de influencia.
 *
 * Responsabilidades:
 *   - Toggle del efecto de actividad (colores dead/born/alive/dying)
 *   - Toggle del área de influencia de patrones
 *   - Paletas predefinidas (config/palettes.js): el selector fija los 4 colores
 *     y la rampa de decaimiento de Generations y del modo 3D
 *   - Sincronización del bloque de color swatches (binario ↔ Generations)
 *   - Color pickers de los 4 estados binarios y de Generations (editar uno
 *     deja la paleta como "Personalizada")
 *
 * Dependencias externas (inyectadas):
 *   - automaton              — instancia de CellularAutomaton
 *   - getShowInfluenceArea   — () => boolean  (estado en CanvasController)
 *   - setShowInfluenceArea   — (v: boolean) => void
 *   - onHideInfluenceArea    — () => void
 *   - addEventListener       — helper compartido de registro+cleanup
 */
class EffectsController {

    /**
     * @param {Object}   options
     * @param {Object}   options.automaton
     * @param {Function} options.getShowInfluenceArea  — () => boolean
     * @param {Function} options.setShowInfluenceArea  — (v) => void
     * @param {Function} options.onHideInfluenceArea   — () => void
     * @param {Function} options.addEventListener
     */
    constructor({
                    automaton,
                    getShowInfluenceArea,
                    setShowInfluenceArea,
                    onHideInfluenceArea,
                    addEventListener
                }) {
        this.automaton = automaton;
        this._getShowInfluenceArea = getShowInfluenceArea;
        this._setShowInfluenceArea = setShowInfluenceArea;
        this._onHideInfluenceArea = onHideInfluenceArea;
        this._addEventListener = addEventListener;

        // Estado propio: actividad visual
        this.showActivityEffect = true;

        // Cleanups de los listeners de swatches (color pickers). Se gestionan
        // aparte del helper central porque los swatches se reemplazan vía
        // innerHTML en cada cambio binario↔Generations: hay que quitar los
        // anteriores antes de re-registrar para no retener nodos desprendidos.
        this._swatchCleanups = [];
    }

    /**
     * Registra un listener de swatch y guarda su removedor en _swatchCleanups.
     * @param {EventTarget} target
     * @param {string} event
     * @param {Function} handler
     */
    _registerSwatchListener(target, event, handler) {
        target.addEventListener(event, handler);
        this._swatchCleanups.push(() => target.removeEventListener(event, handler));
    }

    /** Quita todos los listeners de swatches registrados y vacía el array. */
    _clearSwatchListeners() {
        this._swatchCleanups.forEach(cleanup => cleanup());
        this._swatchCleanups = [];
    }

    // =========================================
    // LIFECYCLE
    // =========================================

    /**
     * Enlaza los controles de efectos.
     * Llamado desde UIController._bindEvents().
     */
    bindEvents() {
        this._addEventListener(
            document.getElementById('influenceToggle'), 'change',
            () => this.toggleInfluenceArea()
        );
        this._addEventListener(
            document.getElementById('quickInfluenceToggle'), 'click',
            () => this.quickToggleInfluenceArea()
        );
        this._addEventListener(
            document.getElementById('activityEffectToggle'), 'change',
            () => this.toggleActivityEffect()
        );
        this._bindActivityColorPickers();

        const paletteSelect = document.getElementById('paletteSelect');
        if (paletteSelect) {
            this._fillPaletteSelect();
            this._addEventListener(paletteSelect, 'change', () => {
                if (paletteSelect.value !== CUSTOM_PALETTE_ID) this.applyPalette(paletteSelect.value);
            });
        }
        // Paleta guardada de una sesión anterior: el renderer arrancó con la Clásica
        this._applyActivePalette();
    }

    // =========================================
    // PALETAS
    // =========================================

    /**
     * Aplica una paleta predefinida a todos los modos: los 4 colores del renderer
     * activo, los swatches, y la rampa de Generations si está activo. El modo 3D
     * y los que se activen después leen la paleta activa.
     * @param {string} id — id de PALETTES
     */
    applyPalette(id) {
        setActivePalette(id);
        this._applyActivePalette();
    }

    /** Lleva la paleta activa al renderer, los swatches, Generations y el selector. */
    _applyActivePalette() {
        const palette = getActivePalette();
        const renderer = this.automaton.renderer;
        for (const {id: inputId, swatchId, key, prop} of BINARY_SWATCHES) {
            if (renderer) renderer[prop] = palette[key];
            const input = document.getElementById(inputId);
            const swatch = document.getElementById(swatchId);
            if (input) input.value = palette[key];
            swatch?.style.setProperty('--swatch-color', palette[key]);
        }
        const generations = this.automaton.generationsEngine;
        if (generations?.isActive) {
            generations.rebuildPalette();
            this.syncActivityColorsBlock(true);
        }
        this._syncPaletteSelect();
        this.automaton._markAllDirty();
        this.automaton.render();
    }

    /** Opciones del selector: las predefinidas y "Personalizada" (solo indicativa). */
    _fillPaletteSelect() {
        const select = document.getElementById('paletteSelect');
        if (!select) return;
        const options = PALETTES.map(p => {
            const o = new Option(t(`palette.${p.id}`), p.id);
            o.dataset.i18n = `palette.${p.id}`;
            return o;
        });
        const custom = new Option(t('palette.custom'), CUSTOM_PALETTE_ID);
        custom.dataset.i18n = 'palette.custom';
        custom.hidden = true;   // no se elige: aparece al editar un swatch
        select.replaceChildren(...options, custom);
        this._syncPaletteSelect();
    }

    _syncPaletteSelect() {
        const select = document.getElementById('paletteSelect');
        if (select) select.value = getActivePalette().id;
    }

    /** Libera los listeners de swatches gestionados localmente. */
    destroy() {
        this._clearSwatchListeners();
        this.automaton = null;
    }

    // =========================================
    // ÁREA DE INFLUENCIA
    // =========================================

    toggleInfluenceArea() {
        const toggle = document.getElementById('influenceToggle');
        this._setShowInfluenceArea(toggle.checked);

        const quickToggle = document.getElementById('quickInfluenceToggle');
        if (quickToggle) {
            quickToggle.className = this._getShowInfluenceArea() ? 'btn-toggle active' : 'btn-toggle';
            quickToggle.style.color = this._getShowInfluenceArea() ? 'var(--secondary)' : '';
        }

        if (!this._getShowInfluenceArea()) this._onHideInfluenceArea();
    }

    quickToggleInfluenceArea() {
        this._setShowInfluenceArea(!this._getShowInfluenceArea());
        const toggle = document.getElementById('influenceToggle');
        if (toggle) toggle.checked = this._getShowInfluenceArea();
        this.toggleInfluenceArea();
    }

    // =========================================
    // EFECTO DE ACTIVIDAD
    // =========================================

    toggleActivityEffect() {
        const toggle = document.getElementById('activityEffectToggle');
        this._toggleActivityEffect(toggle.checked);
    }

    /**
     * Aplica el estado del efecto de actividad al renderer.
     * Llamado directamente por SpecialModeController vía callback.
     * @param {boolean} checked
     */
    _toggleActivityEffect(checked) {
        this.showActivityEffect = checked;
        this.automaton.setShowActivityEffect(checked);
        this.automaton._markAllDirty();
        this.automaton.render();
        this._syncActivityEffectCheckbox();
    }

    _syncActivityEffectCheckbox() {
        const toggle = document.getElementById('activityEffectToggle');
        if (toggle) toggle.checked = this.showActivityEffect;
    }

    // =========================================
    // SWATCHES DE COLOR
    // =========================================

    /**
     * Conmuta el bloque activityColors entre modo binario (4 swatches fijos)
     * y modo Generations (N swatches dinámicos por estado del engine).
     *
     * Llamado por SpecialModeController al activar/desactivar Generations.
     * @param {boolean} generationsActive
     */
    syncActivityColorsBlock(generationsActive) {
        const block = document.getElementById('activityColors');
        if (!block) return;

        const swatchesContainer = block.querySelector('.activity-color-swatches');
        if (!swatchesContainer) return;

        if (!generationsActive) {
            // Restaurar swatches binarios con los colores de la paleta activa. data-hide-in:
            // los modos donde ese color no se ve (igual que en index.html)
            const p = getActivePalette();
            swatchesContainer.innerHTML = `
                <div class="activity-swatch-item">
                    <div class="activity-swatch" id="swatchDead" data-state="dead" style="--swatch-color:${p.dead}" title="Muerto (0→0)">
                        <span class="activity-swatch-label">0</span>
                        <input type="color" value="${p.dead}" id="colorDead">
                    </div>
                </div>
                <div data-hide-in="wireworld" class="activity-swatch-item">
                    <div class="activity-swatch" id="swatchBorn" data-state="born" style="--swatch-color:${p.born}" title="Naciendo (0→1)">
                        <span class="activity-swatch-label">+1</span>
                        <input type="color" value="${p.born}" id="colorBorn">
                    </div>
                </div>
                <div data-hide-in="wireworld rd2d" class="activity-swatch-item">
                    <div class="activity-swatch" id="swatchAlive" data-state="alive" style="--swatch-color:${p.alive}" title="Vivo (1→1)">
                        <span class="activity-swatch-label">1</span>
                        <input type="color" value="${p.alive}" id="colorAlive">
                    </div>
                </div>
                <div data-hide-in="wireworld wolfram ulam-warburton" class="activity-swatch-item">
                    <div class="activity-swatch" id="swatchDying" data-state="dying" style="--swatch-color:${p.dying}" title="Muriendo (1→0)">
                        <span class="activity-swatch-label">−1</span>
                        <input type="color" value="${p.dying}" id="colorDying">
                    </div>
                </div>`;
            this._bindActivityColorPickers();
            return;
        }

        // Modo Generations: swatches dinámicos por estado
        const engine = this.automaton.generationsEngine;
        if (!engine?.isActive) return;

        const C = engine.numStates;
        swatchesContainer.innerHTML = engine._palette.map((color, i) => {
            const safeColor = color ?? '#0f172a';
            const label = i === 0 ? '0' : String(i);
            const title = i === 0 ? 'Muerto' : i === 1 ? 'Vivo' : `Estado ${i}`;
            return `
                <div class="activity-swatch-item">
                    <div class="activity-swatch" id="genSwatch${i}" style="--swatch-color:${safeColor}" title="${title}">
                        <span class="activity-swatch-label">${label}</span>
                        <input type="color" value="${this._cssToHex(safeColor)}" id="genColor${i}" data-state-index="${i}">
                    </div>
                </div>`;
        }).join('');

        this._clearSwatchListeners();
        for (let i = 0; i < C; i++) {
            const input = document.getElementById(`genColor${i}`);
            const swatch = document.getElementById(`genSwatch${i}`);
            if (!input || !swatch) continue;
            this._registerSwatchListener(input, 'input', () => {
                const color = input.value;
                swatch.style.setProperty('--swatch-color', color);
                engine._palette[i] = i === 0 ? null : color;
                markActivePaletteCustom();
                this._syncPaletteSelect();
                this.automaton._markAllDirty();
                this.automaton.render();
            });
        }
    }

    // =========================================
    // PRIVADOS
    // =========================================

    /**
     * Enlaza los 4 color pickers del modo binario (dead/born/alive/dying).
     * Se llama al init y al restaurar el bloque binario desde syncActivityColorsBlock.
     */
    _bindActivityColorPickers() {
        this._clearSwatchListeners();
        for (const {id, swatchId, key, prop} of BINARY_SWATCHES) {
            const input = document.getElementById(id);
            const swatch = document.getElementById(swatchId);
            if (!input || !swatch) continue;

            this._registerSwatchListener(input, 'input', () => {
                const color = input.value;
                swatch.style.setProperty('--swatch-color', color);
                this.automaton.renderer[prop] = color;
                // La paleta activa sigue al swatch: los modos que se activen después lo respetan
                setActiveColor(key, color);
                this._syncPaletteSelect();
                this.automaton._markAllDirty();
                this.automaton.render();
            });
        }
    }

    /**
     * Convierte un color CSS (hsl, hex, rgb) a hex #rrggbb.
     * Usa un canvas 1×1 como intermediario para cualquier formato CSS.
     * @param {string} css
     * @returns {string}
     */
    _cssToHex(css) {
        if (!css || css === 'null') return '#000000';
        if (/^#[0-9a-f]{6}$/i.test(css)) return css;
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = css;
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
        return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
    }
}

export {EffectsController};