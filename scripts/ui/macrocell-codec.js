/**
 * MacrocellCodec — Decoder del formato macrocell de Golly (.mc).
 *
 * Golly guarda patrones grandes como el árbol de cuadrantes de Hashlife, con los
 * nodos repetidos escritos una sola vez. Estructura:
 *   [M2] (golly 4.3)          — firma (obligatoria, primera línea)
 *   #R WireWorld              — regla
 *   #N nombre / #C, #D texto  — nombre y comentarios
 *   #G, #FRAMES, #FRAME…      — generación y timelines: se ignoran
 *   un nodo por línea, numerados desde 1 en orden de aparición (0 = vacío):
 *     - hoja de 8×8 (patrones de dos estados): filas con '.' muerta, '*' viva y
 *       '$' fin de fila; se omiten las celdas y filas finales vacías
 *     - hoja de 2×2 (multiestado): "1 nw ne sw se", con los estados de las celdas
 *     - nodo interno: "k nw ne sw se", lado 2^k, con los números de sus hijos
 *       (siempre definidos antes)
 *   El último nodo es la raíz.
 *
 * El decode calcula el rectángulo ocupado de cada nodo combinando el de sus hijos
 * (sin expandir el árbol, que puede medir 2^60) y dibuja solo los nodos no vacíos
 * dentro de él: el costo es proporcional al patrón, no al árbol.
 */

/** El patrón no cabe en el grid máximo: lleva sus dimensiones para el aviso. */
class PatternTooLargeError extends Error {
    constructor(width, height) {
        super(`Patrón de ${width}×${height}`);
        this.name = 'PatternTooLargeError';
        this.width = width;
        this.height = height;
    }
}

class MacrocellCodec {

    /**
     * @param {string} text
     * @returns {boolean}
     */
    static isFormat(text) {
        return /^\s*\[M2\]/.test(text);
    }

    /**
     * Decodifica un archivo macrocell.
     * @param {string} text
     * @param {{maxSide?: number}} [options] — lado máximo del patrón (sin límite por defecto)
     * @returns {{stateGrid: Uint8Array[], width: number, height: number, rule: string|null,
     *            name: string|null, description: string|null}}
     *   stateGrid: columna-mayor (stateGrid[x][y]), con el estado de cada celda
     * @throws {PatternTooLargeError} si el patrón supera maxSide
     * @throws {Error} si el formato es inválido
     */
    decode(text, {maxSide = Infinity} = {}) {
        const lines = text.replace(/\r\n?/g, '\n').split('\n');
        if (!MacrocellCodec.isFormat(lines[0] ?? '')) throw new Error('Macrocell: falta la firma [M2]');

        let rule = null, name = null;
        const comments = [];
        // Nodo i: level (lado 2^level), y hoja (cells, lado 8 o 2) o hijos (nw ne sw se)
        const level = [0], cells = [null], kids = [null];
        // Rectángulo ocupado relativo a la esquina del nodo (x0 = -1: vacío)
        const bx0 = [-1], by0 = [-1], bx1 = [-1], by1 = [-1];

        for (let li = 1; li < lines.length; li++) {
            const line = lines[li].trim();
            if (!line) continue;
            if (line[0] === '#') {
                const tag = line.slice(0, 2).toUpperCase();
                if (tag === '#R') rule = line.slice(2).trim() || null;
                else if (tag === '#N') name = line.slice(2).trim() || null;
                else if (tag === '#C' || tag === '#D') comments.push(line.slice(2).trim());
                continue;
            }

            if (line[0] === '.' || line[0] === '*' || line[0] === '$') {
                // Hoja de 8×8 (dos estados), fila a fila
                const leaf = new Uint8Array(64);
                let x = 0, y = 0;
                for (const ch of line) {
                    if (ch === '$') {
                        y++;
                        x = 0;
                    } else {
                        if (x > 7 || y > 7) throw new Error(`Macrocell: hoja de 8×8 inválida en la línea ${li + 1}`);
                        if (ch === '*') leaf[y * 8 + x] = 1;
                        x++;
                    }
                }
                this._pushLeaf(leaf, 8, level, cells, kids, bx0, by0, bx1, by1, 3);
                continue;
            }

            const parts = line.split(/\s+/).map(Number);
            if (parts.length !== 5 || parts.some(n => !Number.isInteger(n) || n < 0)) {
                throw new Error(`Macrocell: línea ${li + 1} inválida`);
            }
            const [k, nw, ne, sw, se] = parts;
            if (k === 1) {
                // Hoja de 2×2 (multiestado): estados de nw ne sw se
                this._pushLeaf(Uint8Array.of(nw, ne, sw, se), 2, level, cells, kids, bx0, by0, bx1, by1, 1);
                continue;
            }

            const ch = [nw, ne, sw, se];
            const n = level.length;
            if (ch.some(c => c >= n || (c > 0 && level[c] !== k - 1))) {
                throw new Error(`Macrocell: el nodo de la línea ${li + 1} referencia hijos inválidos`);
            }
            const half = 2 ** (k - 1);
            let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
            for (let q = 0; q < 4; q++) {
                const c = ch[q];
                if (c === 0 || bx0[c] < 0) continue;
                const ox = q & 1 ? half : 0, oy = q & 2 ? half : 0;
                x0 = Math.min(x0, ox + bx0[c]);
                y0 = Math.min(y0, oy + by0[c]);
                x1 = Math.max(x1, ox + bx1[c]);
                y1 = Math.max(y1, oy + by1[c]);
            }
            level.push(k);
            cells.push(null);
            kids.push(ch);
            if (x0 === Infinity) {
                bx0.push(-1);
                by0.push(-1);
                bx1.push(-1);
                by1.push(-1);
            } else {
                bx0.push(x0);
                by0.push(y0);
                bx1.push(x1);
                by1.push(y1);
            }
        }

        const root = level.length - 1;
        if (root < 1) throw new Error('Macrocell: sin nodos');

        const description = comments.join(' ') || null;
        if (bx0[root] < 0) {
            return {stateGrid: [new Uint8Array(1)], width: 1, height: 1, rule, name, description};
        }

        const width = bx1[root] - bx0[root] + 1;
        const height = by1[root] - by0[root] + 1;
        if (width > maxSide || height > maxSide) throw new PatternTooLargeError(width, height);

        const stateGrid = Array.from({length: width}, () => new Uint8Array(height));
        // Recorrido con pila: el nodo y la posición de su esquina en el stateGrid
        const stack = [[root, -bx0[root], -by0[root]]];
        while (stack.length > 0) {
            const [node, ox, oy] = stack.pop();
            const leaf = cells[node];
            if (leaf) {
                const side = leaf.length === 64 ? 8 : 2;
                for (let y = 0; y < side; y++) {
                    for (let x = 0; x < side; x++) {
                        const v = leaf[y * side + x];
                        if (v !== 0) stateGrid[ox + x][oy + y] = v;
                    }
                }
                continue;
            }
            const half = 2 ** (level[node] - 1);
            const ch = kids[node];
            for (let q = 0; q < 4; q++) {
                const c = ch[q];
                if (c !== 0 && bx0[c] >= 0) stack.push([c, ox + (q & 1 ? half : 0), oy + (q & 2 ? half : 0)]);
            }
        }

        return {stateGrid, width, height, rule, name, description};
    }

    /** Agrega una hoja (8×8 o 2×2, fila a fila) con su rectángulo ocupado. */
    _pushLeaf(leaf, side, level, cells, kids, bx0, by0, bx1, by1, leafLevel) {
        let x0 = side, y0 = side, x1 = -1, y1 = -1;
        for (let y = 0; y < side; y++) {
            for (let x = 0; x < side; x++) {
                if (leaf[y * side + x] === 0) continue;
                if (x < x0) x0 = x;
                if (y < y0) y0 = y;
                if (x > x1) x1 = x;
                if (y > y1) y1 = y;
            }
        }
        level.push(leafLevel);
        cells.push(leaf);
        kids.push(null);
        if (x1 < 0) {
            bx0.push(-1);
            by0.push(-1);
            bx1.push(-1);
            by1.push(-1);
        } else {
            bx0.push(x0);
            by0.push(y0);
            bx1.push(x1);
            by1.push(y1);
        }
    }
}

export {MacrocellCodec, PatternTooLargeError};
