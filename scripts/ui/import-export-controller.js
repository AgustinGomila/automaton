import {SpecialEngineManager} from '../core/engines/special-engine-manager.js';
import {t} from './i18n.js';
import {RLECodec} from './rle-codec.js';
import {MCLCodec} from './mcl-codec.js';
import {MacrocellCodec, PatternTooLargeError} from './macrocell-codec.js';
import {parseGollyRule} from '../config/rules.js';
import {NeighborhoodType} from '../core/neighborhood-calculator.js';
import {AppConfig} from '../utils/config.js';

/**
 * ImportExportController — Importación y exportación de patrones.
 *
 * Responsabilidades:
 *   - Exportar el grid (o la selección) como RLE
 *   - Exportar circuitos WireWorld como MCL
 *   - Importar ficheros .rle, .mc (macrocell de Golly), .json y .mcl
 *   - Aplicar la regla del fichero (B/S, Generations, HROT de Golly); con regla
 *     WireWorld activa WireWorld y carga los 4 estados
 *   - Auto-resize del grid cuando el patrón importado no cabe
 *
 * Dependencias inyectadas en el constructor para evitar acoplamiento directo:
 *   - automaton          — instancia de CellularAutomaton
 *   - getSelection       — () => selection | null  (desde CanvasController)
 *   - onShowNotification — (msg, type, duration) => void
 *   - onGridResized      — (width, height) => void  (sincroniza sliders y displays del grid)
 *   - onApplyRule        — async (rule) => void  (vecindad + regla, con sus controles)
 *   - onActivateWireworld — async () => void  (activa WireWorld con su toggle)
 */
class ImportExportController {

    /**
     * @param {Object}   options
     * @param {Object}   options.automaton
     * @param {Function} options.getSelection       — () => {startX,startY,endX,endY}|null
     * @param {Function} options.onShowNotification — (msg, type, duration) => void
     * @param {Function} options.onGridResized      — (width, height) => void
     * @param {Function} options.onApplyRule        — async ({birth, survival, states, neighborhood}) => void
     * @param {Function} options.onActivateWireworld — async () => void
     * @param {Function} options.addEventListener   — helper compartido de registro+cleanup
     */
    constructor({
                    automaton, getSelection, onShowNotification, onGridResized, onApplyRule,
                    onActivateWireworld, addEventListener
                }) {
        this.automaton = automaton;
        this._getSelection = getSelection;
        this._showNotification = onShowNotification;
        this._onGridResized = onGridResized;
        this._onApplyRule = onApplyRule;
        this._onActivateWireworld = onActivateWireworld;
        this._addEventListener = addEventListener;
    }

    /**
     * ¿La regla de un fichero es WireWorld? Golly la llama "WireWorld" y puede
     * llevar el sufijo de grid acotado (":T100,100").
     * @param {string|null} rule
     * @returns {boolean}
     */
    static _isWireworldRule(rule) {
        return /^wireworld$/i.test((rule ?? '').split(':')[0].trim());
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
     * Formatos soportados: .rle, .mc, .json, .mcl
     */
    importPatternFromFile() {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.rle,.mc,.json,.mcl';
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
        const maxSide = AppConfig.GRID.MAX_CELLS;
        try {
            // Formatos con firma propia primero ("[M2]" parecería JSON a detectFormat)
            if (MCLCodec.isFormat(text)) {
                await this._importMCL(text, filename);
                return;
            }
            if (MacrocellCodec.isFormat(text)) {
                const decoded = new MacrocellCodec().decode(text, {maxSide});
                const pattern = Array.from({length: decoded.height},
                    (_, y) => decoded.stateGrid.map(col => (col[y] === 1 ? 1 : 0)));
                await this._importDecoded({...decoded, pattern}, filename.replace(/\.mc$/i, ''));
                return;
            }

            const format = RLECodec.detectFormat(text);
            if (format === 'rle') {
                const decoded = new RLECodec().decode(text, {maxSide});
                await this._importDecoded(decoded, filename.replace(/\.rle$/i, ''));
            } else if (format === 'json') {
                await this._placePattern(JSON.parse(text), {key: 'notif.pattern.imported', type: 'info'});
            } else {
                this._showNotification(t('notif.pattern.invalidFormat'), 'warning', 2500);
            }
        } catch (err) {
            if (err instanceof PatternTooLargeError) {
                this._showNotification(t('notif.pattern.tooLarge',
                    {width: err.width, height: err.height, max: maxSide}), 'warning', 4000);
                return;
            }
            console.error('Error importando patrón:', err);
            this._showNotification(t('notif.pattern.importError'), 'warning', 3000);
        }
    }

    /**
     * Importa un patrón decodificado de RLE o macrocell. Con regla WireWorld carga
     * los 4 estados en WireWorld; si no, aplica la regla y lo coloca como binario.
     * @param {{pattern: number[][], stateGrid: Uint8Array[]|null, width: number,
     *          height: number, rule: string|null, name: string|null,
     *          description: string|null}} decoded
     * @param {string} fallbackName — nombre del fichero sin extensión
     */
    async _importDecoded(decoded, fallbackName) {
        if (ImportExportController._isWireworldRule(decoded.rule)) {
            const stateGrid = decoded.stateGrid
                ?? Array.from({length: decoded.width}, (_, x) => Uint8Array.from(decoded.pattern, r => r[x]));
            await this._importWireworld(stateGrid, decoded.width, decoded.height);
            return;
        }

        // La regla antes que el patrón: Generations toma el grid al activarse
        const notice = decoded.rule
            ? await this._applyRleRule(decoded.rule)
            : {key: 'notif.pattern.imported', type: 'info'};
        this._fitGridTo(decoded.width, decoded.height);
        await this._placePattern({
            pattern: decoded.pattern,
            name: decoded.name || fallbackName,
            description: decoded.description || ''
        }, notice);
    }

    /** Coloca un patrón binario en el centro del grid y muestra el aviso. */
    async _placePattern(patternData, notice) {
        const cx = Math.floor(this.automaton.gridWidth / 2);
        const cy = Math.floor(this.automaton.gridHeight / 2);
        await this.automaton.importPattern(patternData, cx, cy);
        this.automaton.updateStats();
        this.automaton.render();
        this._showNotification(t(notice.key, notice.params), notice.type, notice.type === 'info' ? 2500 : 4000);
    }

    /**
     * Carga un circuito WireWorld con sus 4 estados: activa WireWorld si hace
     * falta, agranda el grid si el circuito no entra y lo centra en un grid limpio.
     * @param {Uint8Array[]} stateGrid — columna-mayor, estados 0…3
     * @param {number} width
     * @param {number} height
     */
    async _importWireworld(stateGrid, width, height) {
        const M = SpecialEngineManager.MODES;
        if (this.automaton.specialMode !== M.WIREWORLD || !this.automaton.wireworldEngine?.isActive) {
            await this._onActivateWireworld();
            if (this.automaton.specialMode !== M.WIREWORLD) {
                this._showNotification(t('notif.pattern.importError'), 'warning', 3000);
                return;
            }
        }
        this._fitGridTo(width, height);
        // Limpiar antes de importar para no superponer circuitos
        this.automaton.clear();
        this.automaton.importWireworldState(stateGrid, width, height);
        this._showNotification(t('notif.pattern.importedWireworld', {width, height}), 'info', 2500);
    }

    /**
     * Agranda el grid si el patrón no entra: cada lado que falte crece al del patrón
     * con un margen del 20% (mín. 20 celdas), redondeado a 5 y hasta el máximo. No
     * achica ni toca los modos con geometría propia (Triangle, Hex).
     * @param {number} width
     * @param {number} height
     */
    _fitGridTo(width, height) {
        const a = this.automaton;
        const M = SpecialEngineManager.MODES;
        if (a.specialMode === M.TRIANGLE || a.specialMode === M.HEXAGONAL) return;

        const round5 = n => Math.round(n / 5) * 5;
        const grow = (need, current) => need <= current ? current
            : Math.min(round5(need + Math.max(20, round5(need * 0.2))), AppConfig.GRID.MAX_CELLS);
        const w = grow(width, a.gridWidth);
        const h = grow(height, a.gridHeight);
        if (w === a.gridWidth && h === a.gridHeight) return;
        a.resizeGrid(w, h);
        this._onGridResized(w, h);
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
     * Importa un fichero MCL. Un circuito WireWorld (#GAME WireWorld, el valor por
     * defecto) se carga con sus 4 estados, activando WireWorld si hace falta; otra
     * familia de MCell, como patrón binario (estado > 0 = vivo) con advertencia.
     * En ambos casos el grid se agranda si el patrón no entra.
     *
     * @param {string} text     — contenido del fichero .mcl
     * @param {string} filename — nombre original del fichero
     */
    async _importMCL(text, filename) {
        const decoded = new MCLCodec().decode(text);
        if (/^wireworld$/i.test(decoded.game ?? '')) {
            await this._importWireworld(decoded.stateGrid, decoded.width, decoded.height);
            return;
        }

        // Otra familia de MCell: binario (estado > 0 = vivo) con advertencia
        const pattern = [];
        for (let y = 0; y < decoded.height; y++) {
            const row = [];
            for (let x = 0; x < decoded.width; x++) {
                row.push((decoded.stateGrid[x]?.[y] ?? 0) > 0 ? 1 : 0);
            }
            pattern.push(row);
        }
        this._fitGridTo(decoded.width, decoded.height);
        await this._placePattern({
            pattern,
            name: decoded.name || filename.replace(/\.mcl$/i, ''),
            description: decoded.description || ''
        }, {key: 'notif.pattern.importedMCLPartial', params: {game: decoded.game}, type: 'warning'});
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