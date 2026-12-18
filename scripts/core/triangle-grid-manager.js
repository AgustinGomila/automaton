/**
 * TriangleGridManager - Gestión de grid triangular
 */
class TriangleGridManager {
    /**
     * @param {number} width
     * @param {number} height
     * @param {Uint8Array[]|null} [grid] - columnas ya creadas (p. ej. vistas sobre la
     *   memoria WASM del paso); las operaciones que modifican el grid escriben sobre
     *   ellas en lugar de reemplazarlas
     */
    constructor(width, height, grid = null) {
        this.width = width;
        this.height = height;
        this.grid = grid ?? this._createEmptyGrid();
    }

    _createEmptyGrid() {
        return Array.from({length: this.width}, () => new Uint8Array(this.height));
    }

    getOrientation(q, r) {
        // Sistema correcto: alternancia por (q + r)
        // (0,0)=up, (0,1)=down, (0,2)=up...
        // (1,0)=down, (1,1)=up, (1,2)=down...
        return ((q + r) & 1) === 0 ? 'up' : 'down';
    }

    isValid(q, r) {
        return q >= 0 && q < this.width && r >= 0 && r < this.height;
    }

    getCell(q, r) {
        if (!this.isValid(q, r)) return 0;
        return this.grid[q][r];
    }

    setCell(q, r, state) {
        if (!this.isValid(q, r)) return false;
        const changed = this.grid[q][r] !== state;
        this.grid[q][r] = state;
        return changed;
    }

    toCartesian(q, r, size) {
        const h = size * Math.sqrt(3) / 2;
        const isUp = this.getOrientation(q, r) === 'up';

        const x = q * (size / 2);
        const y = r * h;

        return {
            x: x,
            y: y,
            orientation: isUp ? 'up' : 'down'
        };
    }

    fromCartesian(x, y, size) {
        const h = size * Math.sqrt(3) / 2;

        const qApprox = x / (size / 2);
        const rApprox = y / h;

        const q = Math.floor(qApprox);
        const r = Math.floor(rApprox);

        // Buscar mejor celda en vecindad
        let best = null, bestDist = Infinity;

        for (let dq = -1; dq <= 1; dq++) {
            for (let dr = -1; dr <= 1; dr++) {
                const cq = q + dq, cr = r + dr;
                if (!this.isValid(cq, cr)) continue;

                const pos = this.toCartesian(cq, cr, size);
                const orient = this.getOrientation(cq, cr);

                // Centroide: △ tiene el vértice arriba (y = r·h) y la base abajo,
                // así que su centroide está a 2h/3; ▽ a h/3. Con centroides correctos
                // el más cercano es exacto (la teselación es el Voronoi de los centroides).
                const cx = pos.x + size / 2;
                const cy = pos.y + (orient === 'up' ? 2 * h / 3 : h / 3);

                const dx = x - cx, dy = y - cy;
                const dist = dx * dx + dy * dy;

                if (dist < bestDist) {
                    bestDist = dist;
                    best = [cq, cr];
                }
            }
        }

        return best ? {q: best[0], r: best[1]} : null;
    }

    resize(newWidth, newHeight) {
        const newGrid = this._createEmptyGrid();
        const copyW = Math.min(this.width, newWidth);
        const copyH = Math.min(this.height, newHeight);

        for (let q = 0; q < copyW; q++) {
            for (let r = 0; r < copyH; r++) {
                newGrid[q][r] = this.grid[q][r];
            }
        }

        this.width = newWidth;
        this.height = newHeight;
        this.grid = newGrid;
        return {grid: newGrid, wasResized: true};
    }

    clear() {
        for (let q = 0; q < this.width; q++) this.grid[q].fill(0);
    }

    /** Triángulos vivos. Suma sin ramas por columna: los estados son 0 o 1. */
    countPopulation() {
        let count = 0;
        for (let q = 0; q < this.width; q++) {
            const col = this.grid[q];
            for (let r = 0; r < this.height; r++) count += col[r];
        }
        return count;
    }

    /** Desplaza el grid con wrap. Escribe sobre las mismas columnas (pueden ser vistas WASM). */
    shift(dx, dy) {
        const w = this.width, h = this.height;
        const dst = Array.from({length: w}, () => new Uint8Array(h));
        for (let q = 0; q < w; q++) {
            const srcQ = ((q - dx) % w + w) % w;
            const srcCol = this.grid[srcQ];
            const dstCol = dst[q];
            for (let r = 0; r < h; r++) {
                dstCol[r] = srcCol[((r - dy) % h + h) % h];
            }
        }
        for (let q = 0; q < w; q++) this.grid[q].set(dst[q]);
    }
}

export {TriangleGridManager};