/**
 * GenerationsEngine — Motor de autómatas celulares tipo "Generaciones" (B/S/C).
 *
 * Extiende el modelo Life-like binario añadiendo C estados (C ≥ 2):
 *   - Estado 0:       muerto (vacío)
 *   - Estado 1:       vivo activo — aplica reglas B y S
 *   - Estados 2..C-1: moribundo — decrementan 1 por generación hasta llegar a 0
 *
 * Solo el estado 1 cuenta como vecino vivo para las reglas B/S.
 * El envejecimiento (2→3→…→0) es determinista y no depende de vecinos.
 *
 * ─── Población ─────────────────────────────────────────────────────────
 * La población reportada (getPopulation) cuenta TODAS las celdas en estado
 * distinto de 0 —vivas y moribundas—, igual que MCell y que los demás
 * motores multiestado (WireWorld, Langton). grid[][] en cambio solo refleja
 * el estado 1: es la superficie de edición binaria, no la métrica.
 *
 * ─── Convención de índice plano ────────────────────────────────────────
 * Column-major:  index = x * gridHeight + y
 * Consistente con GridRenderer y GridManager.
 *
 * ─── Grids rectangulares ───────────────────────────────────────────────
 * Lee gridWidth/gridHeight desde _ctx en cada operación; no guarda
 * snapshots de dimensiones, por lo que funciona tras resize.
 *
 * Notación Golly: S/B/C  (ej. "25/03467/6" o "03467/25/6" según variante)
 * Notación canónica usada internamente: B.../S.../C
 *
 * Referencia: Dewdney (1988), Bays (1987), MCell documentation.
 */
import {resizedColumns} from '../grid-manager.js';
import {decayColors, getActivePalette} from '../../config/palettes.js';

class GenerationsEngine {

    /**
     * @param {Object} ctx  Contexto inyectado por SpecialEngineManager
     *   ctx.grid       → automaton.grid (Uint8Array[])
     *   ctx.gridWidth  → ancho actual del grid
     *   ctx.gridHeight → alto actual del grid
     *   ctx.renderer   → GridRenderer activo
     *   ctx.wrapEdges  → boolean, modo toroidal
     */
    constructor(ctx) {
        this._ctx = ctx;
        this.isActive = false;

        // Regla
        this.birth = [3];
        this.survival = [2, 3];
        this.numStates = 2;           // C — número total de estados (mín 2)

        // Lookup tables indexadas por nº de vecinos en estado 1 (Moore r1 → 0..8).
        // Sustituyen el `new Set(...)` que se asignaba en cada step() y el Set.has()
        // del hot-loop por un acceso a Uint8Array. Se reconstruyen en activate().
        this._birthLUT = new Uint8Array(9);
        this._survivalLUT = new Uint8Array(9);

        // Grids de estados 0..C-1 (column-major, igual que ctx.grid)
        this.stateGrid = null;
        this._backGrid = null;

        this.generation = 0;
        this._changedCells = [];      // índices planos x*gridHeight+y

        // Población: celdas con estado ≠ 0. Mantenida exacta por los caminos
        // internos (activate/reset/randomize/step); las ediciones externas
        // que mutan stateGrid la refrescan vía recountPopulation().
        this._population = 0;

        // Paleta de colores: _palette[state] → string CSS | null
        this._palette = [];
    }

    // =========================================
    // CICLO DE VIDA
    // =========================================

    /**
     * Activa el motor con la configuración dada.
     * Respeta el dibujo actual del usuario (celdas vivas → estado 1).
     * @param {Object} options
     * @param {number[]} options.birth
     * @param {number[]} options.survival
     * @param {number}   options.numStates — C, mínimo 2
     */
    activate({birth, survival, numStates} = {}) {
        this.birth = birth ?? [3];
        this.survival = survival ?? [2, 3];
        this.numStates = Math.max(2, Math.min(numStates ?? 2, 256));

        this._birthLUT.fill(0);
        this._survivalLUT.fill(0);
        for (const b of this.birth) if (b >= 0 && b <= 8) this._birthLUT[b] = 1;
        for (const s of this.survival) if (s >= 0 && s <= 8) this._survivalLUT[s] = 1;

        const {gridWidth: gw, gridHeight: gh, grid} = this._ctx;

        this.stateGrid = this._allocGrid(gw, gh);
        this._backGrid = this._allocGrid(gw, gh);

        // Importar grid binario actual → estado 1
        let pop = 0;
        for (let x = 0; x < gw; x++) {
            for (let y = 0; y < gh; y++) {
                const s = grid[x][y] ? 1 : 0;
                this.stateGrid[x][y] = s;
                pop += s;
            }
        }
        this._population = pop;

        this._buildPalette();
        this._ctx.renderer.setColorProvider(this._colorProvider.bind(this), {
            columns: () => this.stateGrid,
            palette: () => this._palette
        });
        this._ctx.renderer.markAllDirty();

        this.generation = 0;
        this._changedCells = [];
        this.isActive = true;

        console.debug(`🌀 Generations activado: B${this.birth.join('')}/S${this.survival.join('')}/C${this.numStates} [${gw}×${gh}]`);
        return this;
    }

    deactivate() {
        this.isActive = false;
        this.stateGrid = null;
        this._backGrid = null;
        this._ctx.renderer?.setColorProvider(null);
        console.debug('🌀 Generations desactivado');
    }

    /**
     * Reinicia stateGrid re-importando el grid binario actual.
     * Si las dimensiones cambiaron (ej. tras resizeGrid), recrea los buffers.
     */
    reset() {
        this.generation = 0;
        this._changedCells = [];
        if (!this.stateGrid) return;

        const {gridWidth: gw, gridHeight: gh, grid} = this._ctx;

        // Recrear buffers si cualquiera de las dimensiones cambió
        if (this.stateGrid.length !== gw || this.stateGrid[0]?.length !== gh) {
            this.stateGrid = this._allocGrid(gw, gh);
            this._backGrid = this._allocGrid(gw, gh);
        } else {
            for (let x = 0; x < gw; x++) this.stateGrid[x].fill(0);
        }

        let pop = 0;
        for (let x = 0; x < gw; x++) {
            for (let y = 0; y < gh; y++) {
                const s = grid[x][y] ? 1 : 0;
                this.stateGrid[x][y] = s;
                pop += s;
            }
        }
        this._population = pop;
        this._ctx.renderer.markAllDirty();
    }

    /** El grid de la app cambió de tamaño: el estado (moribundas incluidas) lo sigue. */
    resize(gw, gh) {
        this.stateGrid = resizedColumns(this.stateGrid, gw, gh);
        this._backGrid = this._allocGrid(gw, gh);
        this._changedCells = [];
        this.recountPopulation();
    }

    /**
     * Randomiza con estados 0 y 1 (los estados moribundos emergen solos).
     * @param {number} density — proporción de celdas vivas (0-1)
     */
    randomize(density = 0.35) {
        if (!this.stateGrid) return;
        const {gridWidth: gw, gridHeight: gh, grid} = this._ctx;

        let pop = 0;
        for (let x = 0; x < gw; x++) {
            for (let y = 0; y < gh; y++) {
                const s = Math.random() < density ? 1 : 0;
                this.stateGrid[x][y] = s;
                grid[x][y] = s;
                pop += s;
            }
        }
        this._population = pop;

        this.generation = 0;
        this._changedCells = [];
        this._ctx.renderer.markAllDirty();
    }

    // =========================================
    // PASO DE SIMULACIÓN
    // =========================================

    /**
     * Avanza una generación con doble buffer (swap sin allocaciones).
     *
     * Regla por estado actual (cur):
     *   cur=0 → nace si n vecinos estado-1 ∈ birth
     *   cur=1 → sobrevive si n vecinos estado-1 ∈ survival; si no → 2 (o 0 si C=2)
     *   cur≥2 → moribundo: avanza al siguiente estado ((cur+1) % C)
     *
     * @returns {boolean} true siempre — Generations no tiene estado estable detectado.
     */
    step() {
        if (!this.isActive || !this.stateGrid) return false;

        const {gridWidth: gw, gridHeight: gh, grid, wrapEdges: wrap} = this._ctx;
        const sg = this.stateGrid;
        const back = this._backGrid;
        const C = this.numStates;
        const bLUT = this._birthLUT;
        const sLUT = this._survivalLUT;
        const renderer = this._ctx.renderer;

        const changed = this._changedCells;
        changed.length = 0;
        let pop = 0;

        for (let x = 0; x < gw; x++) {
            const xm = wrap ? (x === 0 ? gw - 1 : x - 1) : x - 1;
            const xp = wrap ? (x === gw - 1 ? 0 : x + 1) : x + 1;

            // Punteros de columna izq/centro/der: dependen solo de x, no de y.
            // Hoisteados fuera del bucle interno para no re-indexar sg[xm]/sg[x]/sg[xp]
            // en cada una de las gh celdas (el conteo de vecinos va inline, no en helper).
            const colM = (xm >= 0 && xm < gw) ? sg[xm] : null;
            const col = sg[x];
            const colP = (xp >= 0 && xp < gw) ? sg[xp] : null;
            const backCol = back[x];
            const gridCol = grid[x];
            const xBase = x * gh;

            for (let y = 0; y < gh; y++) {
                const cur = col[y];
                let next;

                if (cur <= 1) {
                    const ym = wrap ? (y === 0 ? gh - 1 : y - 1) : y - 1;
                    const yp = wrap ? (y === gh - 1 ? 0 : y + 1) : y + 1;
                    const ymOk = ym >= 0 && ym < gh;
                    const ypOk = yp >= 0 && yp < gh;

                    // Vecinos en estado 1 (Moore r1). Columnas izq/der son null en
                    // los bordes no-toroidales; ymOk/ypOk excluyen filas fuera del grid.
                    let n = 0;
                    if (colM) {
                        if (ymOk && colM[ym] === 1) n++;
                        if (colM[y] === 1) n++;
                        if (ypOk && colM[yp] === 1) n++;
                    }
                    if (ymOk && col[ym] === 1) n++;
                    if (ypOk && col[yp] === 1) n++;
                    if (colP) {
                        if (ymOk && colP[ym] === 1) n++;
                        if (colP[y] === 1) n++;
                        if (ypOk && colP[yp] === 1) n++;
                    }

                    next = cur === 0
                        ? bLUT[n]
                        : (sLUT[n] ? 1 : (C > 2 ? 2 : 0));
                } else {
                    // Moribundo: avanzar al siguiente estado de envejecimiento
                    next = (cur + 1) % C;
                }

                backCol[y] = next;
                if (next !== 0) pop++;

                if (next !== cur) {
                    const idx = xBase + y;
                    changed.push(idx);
                    // Solo estado 1 es "vivo" para el resto del sistema
                    gridCol[y] = next === 1 ? 1 : 0;
                    renderer.markDirtyIndex(idx);
                }
            }
        }

        // Swap de buffers sin allocaciones
        this._backGrid = sg;
        this.stateGrid = back;
        this._population = pop;
        this.generation++;

        return true;
    }

    getChangedCells() {
        return this._changedCells;
    }

    // =========================================
    // POBLACIÓN
    // =========================================

    /**
     * Población actual: celdas en cualquier estado ≠ 0 (vivas + moribundas).
     * O(1). Exacta tras activate/reset/randomize/step; las ediciones que
     * mutan stateGrid desde fuera del motor deben refrescarla con
     * recountPopulation().
     */
    getPopulation() {
        return this._population;
    }

    /**
     * Recuenta la población escaneando stateGrid y actualiza el contador.
     * O(N); pensado para los caminos de edición (paste/import/flood-fill)
     * que escriben stateGrid directamente.
     */
    recountPopulation() {
        if (!this.stateGrid) return 0;
        const {gridWidth: gw, gridHeight: gh} = this._ctx;
        let pop = 0;
        for (let x = 0; x < gw; x++) {
            const col = this.stateGrid[x];
            for (let y = 0; y < gh; y++) {
                if (col[y] !== 0) pop++;
            }
        }
        this._population = pop;
        return pop;
    }

    // =========================================
    // INFO
    // =========================================

    getInfo() {
        return {
            birth: this.birth,
            survival: this.survival,
            numStates: this.numStates,
            generation: this.generation,
            ruleString: `B${this.birth.join('')}/S${this.survival.join('')}/C${this.numStates}`
        };
    }

    // =========================================
    // PRIVADOS
    // =========================================

    /**
     * Aloca un grid column-major Uint8Array[w][h], inicializado a cero.
     * @param {number} w - ancho (número de columnas)
     * @param {number} h - alto (número de filas por columna); por defecto = w
     */
    _allocGrid(w, h = w) {
        const g = new Array(w);
        for (let x = 0; x < w; x++) g[x] = new Uint8Array(h);
        return g;
    }

    /**
     * Construye la paleta de colores para C estados desde la paleta activa
     * (config/palettes.js), compartida con el modo 3D.
     * Estado 0   → null (fondo del renderer)
     * Estado 1   → color vivo de la paleta
     * Estados 2..C-1 → rampa de decaimiento de la paleta: el más reciente
     *   primero, el más antiguo al final.
     * Público para que la UI la reconstruya al elegir otra paleta.
     */
    rebuildPalette() {
        this._buildPalette();
    }

    _buildPalette() {
        this._palette = new Array(this.numStates);
        this._palette[0] = null;  // muerto — renderer usa fondo

        if (this.numStates === 2) {
            this._palette[1] = null;  // usa color alive estándar del renderer
            return;
        }

        const palette = getActivePalette();
        this._palette[1] = palette.alive;
        const decay = decayColors(this.numStates - 2, palette);
        for (let i = 0; i < decay.length; i++) this._palette[2 + i] = decay[i];
    }

    /**
     * Proveedor de color para GridRenderer.setColorProvider().
     * Recibe un índice plano (x * gridHeight + y) y devuelve color CSS o null.
     */
    _colorProvider(cellIndex) {
        if (!this.stateGrid) return null;
        const gh = this._ctx.gridHeight;
        const x = (cellIndex / gh) | 0;
        const y = cellIndex % gh;
        return this._palette[this.stateGrid[x]?.[y]] ?? null;
    }
}

export {GenerationsEngine};