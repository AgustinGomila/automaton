import {SpecialEngineManager} from '../core/engines/special-engine-manager.js';
import {t} from './i18n.js';
import {RLECodec} from './rle-codec.js';
import {MCLCodec} from './mcl-codec.js';
import {parseGollyRule} from '../config/rules.js';
import {NeighborhoodType} from '../core/neighborhood-calculator.js';
import {AppConfig} from '../utils/config.js';

/**
 * ImportExportController — Importación y exportación de patrones.
 *
 * Responsabilidades:
 *   - Exportar el grid (o la selección) como RLE
 *   - Exportar circuitos WireWorld como MCL
 *   - Importar ficheros .rle, .json y .mcl desde el sistema de ficheros
 *   - Aplicar la regla de un RLE importado (B/S, Generations, HROT de Golly)
 *   - Auto-resize del grid cuando el patrón importado no cabe
 *
 * Dependencias inyectadas en el constructor para evitar acoplamiento directo:
 *   - automaton          — instancia de CellularAutomaton
 *   - getSelection       — () => selection | null  (desde CanvasController)
 *   - onShowNotification — (msg, type, duration) => void
 *   - onGridResized      — (newSize) => void  (sincroniza slider+display del grid)
 *   - onApplyRule        — async (rule) => void  (vecindad + regla, con sus controles)
 */
class ImportExportController {

    /**
     * @param {Object}   options
     * @param {Object}   options.automaton
     * @param {Function} options.getSelection       — () => {startX,startY,endX,endY}|null
     * @param {Function} options.onShowNotification — (msg, type, duration) => void
     * @param {Function} options.onGridResized      — (newSize) => void
     * @param {Function} options.onApplyRule        — async ({birth, survival, states, neighborhood}) => void
     * @param {Function} options.addEventListener   — helper compartido de registro+cleanup
     */
    constructor({automaton, getSelection, onShowNotification, onGridResized, onApplyRule, addEventListener}) {
        this.automaton = automaton;
        this._getSelection = getSelection;
        this._showNotification = onShowNotification;
        this._onGridResized = onGridResized;
        this._onApplyRule = onApplyRule;
        this._addEventListener = addEventListener;
    }

    // =========================================
    // LIFECYCLE
    // =========================================

    /**
     * Enlaza los botones de importar/exportar.
     * Llamado desde UIController._bindEvents().
     */
    bindEvents() {
        this._addEventListener(
            document.getElementById('exportBtn'), 'click', () => this.exportPattern()
        );
        this._addEventListener(
            document.getElementById('importBtn'), 'click', () => this.importPatternFromFile()
        );
    }

    // =========================================
    // EXPORTAR
    // =========================================

    /**
     * Exporta el grid (o la selección activa) como .rle.
     * En modo WireWorld exporta como .mcl con los 4 estados completos.
     */
    exportPattern() {
        // WireWorld: exportar en formato MCL (preserva los 4 estados)
        if (this.automaton.specialMode === SpecialEngineManager.MODES.WIREWORLD
            && this.automaton.wireworldEngine?.isActive) {
            this._exportMCL();
            return;
        }

        // Calcular bounds si hay selección activa
        const sel = this._getSelection();
        const bounds = sel ? {
            minX: Math.min(sel.startX, sel.endX),
            minY: Math.min(sel.startY, sel.endY),
            maxX: Math.max(sel.startX, sel.endX),
            maxY: Math.max(sel.startY, sel.endY)
        } : null;

        const patternData = this.automaton.exportPattern(bounds);
        if (!patternData) {
            this._showNotification(t('notif.pattern.empty'), 'warning', 2000);
            return;
        }

        const codec = new RLECodec();
        // Notación de Golly: B/S con Moore radio 1, HROT con el resto de las vecindades
        const ruleString = this.automaton.rule
            ? this.automaton.formatRule()
            : 'B3/S23';

        const rleText = codec.encode({
            pattern: patternData.pattern,
            name: patternData.name,
            description: patternData.description,
            rule: ruleString
        });

        this._downloadText(rleText, `pattern-${Date.now()}.rle`);
        this._showNotification(t('notif.pattern.exported'), 'info', 2000);
    }

    /**
     * Exporta el circuito WireWorld activo como .mcl (estados 0-3 preservados).
     */
    _exportMCL() {
        const state = this.automaton.exportWireworldState();
        if (!state) {
            this._showNotification(t('notif.pattern.empty'), 'warning', 2000);
            return;
        }

        const codec = new MCLCodec();
        const mclText = codec.encode(state);
        if (!mclText) {
            this._showNotification(t('notif.pattern.empty'), 'warning', 2000);
            return;
        }

        this._downloadText(mclText, `wireworld-${Date.now()}.mcl`);
        this._showNotification(t('notif.pattern.exported'), 'info', 2000);
    }

    // =========================================
    // IMPORTAR
    // =========================================

    /**
     * Abre el diálogo de fichero y carga el patrón seleccionado.
     * Formatos soportados: .rle, .json, .mcl
     */
    importPatternFromFile() {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.rle,.json,.mcl';
        input.onchange = (e) => {
            const file = e.target.files[0];
            if (!file) return;

            const reader = new FileReader();
            reader.onload = (ev) => this._handleFileLoad(ev.target.result, file.name);
            reader.readAsText(file);
        };
        input.click();
    }

    /**
     * Procesa el contenido del fichero cargado.
     * Detecta el formato y delega a la ruta de importación correspondiente.
     *
     * @param {string} text     — contenido del fichero
     * @param {string} filename — nombre original (para el fallback de nombre de patrón)
     */
    async _handleFileLoad(text, filename) {
        try {
            // MCL tiene firma propia — detectar primero
            if (MCLCodec.isFormat(text)) {
                this._importMCL(text, filename);
                return;
            }

            const format = RLECodec.detectFormat(text);
            let patternData;
            let notice = {key: 'notif.pattern.imported', type: 'info'};

            if (format === 'rle') {
                const codec = new RLECodec();
                const decoded = codec.decode(text);
                patternData = {
                    pattern: decoded.pattern,
                    name: decoded.name || filename.replace(/\.rle$/i, ''),
                    description: decoded.description || '',
                };
                // La regla antes que el patrón: Generations toma el grid al activarse
                if (decoded.rule) notice = await this._applyRleRule(decoded.rule);
            } else if (format === 'json') {
                patternData = JSON.parse(text);
            } else {
                this._showNotification(t('notif.pattern.invalidFormat'), 'warning', 2500);
                return;
            }

            const cx = Math.floor(this.automaton.gridWidth / 2);
            const cy = Math.floor(this.automaton.gridHeight / 2);
            await this.automaton.importPattern(patternData, cx, cy);
            this.automaton.updateStats();
            this.automaton.render();
            this._showNotification(t(notice.key, notice.params), notice.type, notice.type === 'info' ? 2500 : 4000);

        } catch (err) {
            console.error('Error importando patrón:', err);
            this._showNotification(t('notif.pattern.importError'), 'warning', 3000);
        }
    }

    /**
     * Aplica la regla de la cabecera de un RLE, como hace Golly al abrir un patrón:
     * cambia vecindad, regla y estados. Si el simulador no la soporta, o el modo
     * activo tiene su propia regla, mantiene la actual.
     *
     * @param   {string} ruleText — "rule =" de la cabecera
     * @returns {Promise<{key: string, params?: Object, type: string}>} aviso para el usuario
     */
    async _applyRleRule(ruleText) {
        const {status, notation} = await this.applyRuleText(ruleText);
        if (status === 'locked') {
            return {key: 'notif.pattern.ruleNotApplied', params: {rule: ruleText}, type: 'warning'};
        }
        if (status === 'unsupported') {
            return {key: 'notif.pattern.ruleUnsupported', params: {rule: ruleText}, type: 'warning'};
        }
        return {key: 'notif.pattern.importedWithRule', params: {rule: notation}, type: 'info'};
    }

    /**
     * Aplica una regla escrita en notación de Golly (ver parseGollyRule): vecindad,
     * regla y estados. La usan la cabecera de un RLE y el pegado de una regla.
     *
     * @param   {string} ruleText
     * @returns {Promise<{status: 'applied'|'unsupported'|'locked', notation?: string}>}
     *   locked: el modo activo tiene su propia regla; unsupported: sintaxis o límites
     *   (radio, estados) que el simulador no soporta. En ambos se mantiene la actual.
     */
    async applyRuleText(ruleText) {
        const mode = this.automaton.specialMode;
        // Modo estándar: specialMode null (o 'standard')
        if (mode && mode !== SpecialEngineManager.MODES.STANDARD && mode !== SpecialEngineManager.MODES.GENERATIONS) {
            return {status: 'locked'};
        }

        let rule;
        try {
            rule = parseGollyRule(ruleText);
        } catch {
            return {status: 'unsupported'};
        }

        const {type, radius, offsets} = rule.neighborhood;
        const neighborCount = type === NeighborhoodType.CUSTOM ? offsets.length
            : type === NeighborhoodType.NEUMANN ? 2 * radius * (radius + 1)
                : (2 * radius + 1) ** 2 - 1;
        const maxStates = Number(document.getElementById('generationsStates')?.max) || 16;
        const supported = radius <= AppConfig.NEIGHBORHOOD.MAX_RADIUS
            && neighborCount > 0
            && rule.states <= maxStates
            // Generations corre solo con Moore radio 1
            && (rule.states === 2 || (type === NeighborhoodType.MOORE && radius === 1));
        if (!supported) return {status: 'unsupported'};

        // Conteos que la vecindad no alcanza (p. ej. B9 en Moore radio 1): no cambian nada
        const reachable = values => values.filter(n => n <= neighborCount);
        await this._onApplyRule({
            ...rule,
            birth: reachable(rule.birth),
            survival: reachable(rule.survival)
        });
        // Con la regla importada: en Generations automaton.rule sigue siendo la estándar
        const notation = this.automaton.formatRule(rule.birth, rule.survival)
            + (rule.states > 2 ? `/C${rule.states}` : '');
        return {status: 'applied', notation};
    }

    /**
     * Importa un fichero MCL (circuito WireWorld).
     *
     * Si el patrón no cabe en el grid actual, lo amplía automáticamente con
     * un margen del 20% (mín. 20 celdas). Notifica al exterior vía onGridResized
     * para que el slider del grid se actualice.
     *
     * Si WireWorld está activo, carga los 4 estados directamente.
     * Si no, importa como patrón binario estándar (conductor=1) con advertencia.
     *
     * @param {string} text     — contenido del fichero .mcl
     * @param {string} filename — nombre original del fichero
     */
    _importMCL(text, filename) {
        try {
            const codec = new MCLCodec();
            const decoded = codec.decode(text);

            // Auto-resize: ampliar el grid si el patrón no cabe
            const needed = Math.max(decoded.width, decoded.height);
            const current = Math.max(this.automaton.gridWidth, this.automaton.gridHeight);
            if (needed > current) {
                const margin = Math.max(20, Math.round(needed * 0.2 / 5) * 5);
                const newSize = Math.min(Math.round((needed + margin) / 5) * 5, 1000);
                this.automaton.resizeGrid(newSize);
                // Notificar al exterior para sincronizar slider y display
                this._onGridResized(newSize);
            }

            // Limpiar el grid antes de importar para no superponer circuitos
            this.automaton.clear();

            if (this.automaton.specialMode === SpecialEngineManager.MODES.WIREWORLD
                && this.automaton.wireworldEngine?.isActive) {
                // WireWorld activo: cargar con los 4 estados completos
                this.automaton.importWireworldState(decoded.stateGrid, decoded.width, decoded.height);
                this._showNotification(t('notif.pattern.imported'), 'info', 2000);
                return;
            }

            // WireWorld no activo: importar como binario (conductor=1) con advertencia
            const pattern = [];
            for (let y = 0; y < decoded.height; y++) {
                const row = [];
                for (let x = 0; x < decoded.width; x++) {
                    row.push((decoded.stateGrid[x]?.[y] ?? 0) > 0 ? 1 : 0);
                }
                pattern.push(row);
            }
            const patternData = {
                pattern,
                name: decoded.name || filename.replace(/\.mcl$/i, ''),
                description: decoded.description || ''
            };
            const cx = Math.floor(this.automaton.gridWidth / 2);
            this.automaton.importPattern(patternData, cx, Math.floor(this.automaton.gridHeight / 2));
            this.automaton.updateStats();
            this.automaton.render();
            this._showNotification(t('notif.pattern.importedMCLPartial'), 'warning', 3000);

        } catch (err) {
            console.error('Error importando MCL:', err);
            this._showNotification(t('notif.pattern.importError'), 'warning', 3000);
        }
    }

    // =========================================
    // UTILIDADES PRIVADAS
    // =========================================

    /**
     * Descarga un texto como fichero usando un <a> temporal.
     * @param {string} text     — contenido del fichero
     * @param {string} filename — nombre del fichero descargado
     */
    _downloadText(text, filename) {
        const blob = new Blob([text], {type: 'text/plain'});
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }
}

export {ImportExportController};