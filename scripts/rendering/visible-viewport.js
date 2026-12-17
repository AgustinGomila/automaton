/**
 * VisibleViewport — región visible de un canvas "anfitrión" dentro de su
 * contenedor con scroll, para los renderers cuyo contenido crece con el zoom
 * (Hex y Triangle, WebGL2 y Canvas 2D).
 *
 * El anfitrión (#canvas) solo aporta layout, scroll y eventos del mouse: se
 * dimensiona por CSS al tamaño geométrico del contenido con un bitmap mínimo, y
 * el renderer dibuja en capas propias del tamaño de la región visible (place()).
 * Con zoom alto el contenido mide decenas de millones de píxeles: un canvas de ese
 * tamaño excede los topes del navegador (drawing buffer WebGL ~33M px, canvas 2D
 * ~268M px) y se pinta estirado, corrido o en blanco.
 *
 * Sin contenedor con scroll (canvas fuera del DOM, p. ej. el benchmark) la región
 * visible es el contenido completo.
 */
class VisibleViewport {
    /**
     * @param {HTMLCanvasElement} host — #canvas
     * @param {Function} onChange — llamado en el próximo frame cuando la región
     *   visible cambia por scroll o por el tamaño del contenedor (con la
     *   simulación en pausa no hay otro render que la actualice)
     */
    constructor(host, onChange) {
        this.host = host;
        /** Región visible, en px del contenido. */
        this.x = 0;
        this.y = 0;
        this.w = 0;
        this.h = 0;
        /** Tamaño del contenido (px). */
        this.width = 0;
        this.height = 0;

        this._onChange = onChange;
        this._raf = 0;
        this._handler = () => {
            if (this.update() && !this._raf) {
                this._raf = requestAnimationFrame(() => {
                    this._raf = 0;
                    this._onChange();
                });
            }
        };

        this._scrollEl = VisibleViewport.scrollParent(host);
        this._resizeObserver = null;
        if (this._scrollEl) {
            this._scrollEl.addEventListener('scroll', this._handler, {passive: true});
            this._resizeObserver = new ResizeObserver(this._handler);
            this._resizeObserver.observe(this._scrollEl);
        }
    }

    /** Clave de la región actual: las capas se re-dimensionan cuando cambia. */
    get key() {
        return `${this.x},${this.y},${this.w},${this.h}`;
    }

    /** Primer ancestro con scroll (overflow auto/scroll), o null. */
    static scrollParent(el) {
        for (let p = el.parentElement; p; p = p.parentElement) {
            const o = getComputedStyle(p);
            if (/(auto|scroll)/.test(o.overflow + o.overflowX + o.overflowY)) return p;
        }
        return null;
    }

    /**
     * Fija el tamaño del contenido: #canvas lo toma por CSS (layout y escala del
     * mouse) con un bitmap de 1×1, que no se dibuja.
     * @param {number} width
     * @param {number} height
     * @param {HTMLElement|null} [container] — #canvas-container (+20 px de padding)
     */
    setSize(width, height, container = null) {
        this.width = width;
        this.height = height;
        const host = this.host;
        if (host.width !== 1) host.width = 1;
        if (host.height !== 1) host.height = 1;
        host.style.width = width + 'px';
        host.style.height = height + 'px';
        if (container) {
            container.style.width = (width + 20) + 'px';
            container.style.height = (height + 20) + 'px';
        }
        this.update();
    }

    /**
     * Recalcula la región visible.
     * @returns {boolean} true si cambió
     */
    update() {
        let x = 0, y = 0, w = this.width, h = this.height;
        const s = this._scrollEl;
        if (s) {
            const c = this.host.getBoundingClientRect();
            const r = s.getBoundingClientRect();
            const left = r.left + s.clientLeft;
            const top = r.top + s.clientTop;
            x = Math.max(0, Math.floor(left - c.left));
            y = Math.max(0, Math.floor(top - c.top));
            w = Math.max(0, Math.min(this.width, Math.ceil(left + s.clientWidth - c.left)) - x);
            h = Math.max(0, Math.min(this.height, Math.ceil(top + s.clientHeight - c.top)) - y);
        }
        if (x === this.x && y === this.y && w === this.w && h === this.h) return false;
        this.x = x;
        this.y = y;
        this.w = w;
        this.h = h;
        return true;
    }

    /**
     * Ubica una capa (canvas absoluto, hermano de #canvas) sobre la región visible.
     * @param {HTMLCanvasElement} el
     */
    place(el) {
        el.style.width = this.w + 'px';
        el.style.height = this.h + 'px';
        el.style.left = (this.host.offsetLeft + this.x) + 'px';
        el.style.top = (this.host.offsetTop + this.y) + 'px';
    }

    /**
     * Coordenadas del puntero en px del contenido.
     * @returns {{x: number, y: number}}
     */
    toContent(clientX, clientY) {
        const rect = this.host.getBoundingClientRect();
        return {
            x: (clientX - rect.left) * (this.width / rect.width),
            y: (clientY - rect.top) * (this.height / rect.height),
        };
    }

    /** Rango de columnas/filas de triángulos que tocan la región visible. */
    triangleRange(cellSize, cols, rows) {
        // (q, r) ocupa x ∈ [q·cs/2, q·cs/2 + cs], y ∈ [r·h, (r+1)·h]
        const half = cellSize / 2;
        const h = cellSize * Math.sqrt(3) / 2;
        return {
            q0: Math.max(0, Math.floor((this.x - cellSize) / half)),
            q1: Math.min(cols, Math.ceil((this.x + this.w) / half) + 1),
            r0: Math.max(0, Math.floor(this.y / h)),
            r1: Math.min(rows, Math.ceil((this.y + this.h) / h) + 1),
        };
    }

    destroy() {
        this._scrollEl?.removeEventListener('scroll', this._handler);
        this._resizeObserver?.disconnect();
        this._scrollEl = null;
        this._resizeObserver = null;
        if (this._raf) cancelAnimationFrame(this._raf);
        this._raf = 0;
    }
}

/**
 * Aristas del grid triangular dentro de la región visible `view`, en un contexto
 * del tamaño de esa región. Horizontales y = r·h y diagonales x ± y/√3 = k·w con
 * k impar (los k pares no son aristas). Solo se trazan las líneas que cruzan la
 * región.
 * @param {CanvasRenderingContext2D} ctx
 * @param {VisibleViewport} view
 * @param {number} size — lado del triángulo (cellSize)
 * @param {number} rows
 * @param {string} color
 */
function strokeTriangleGrid(ctx, view, size, rows, color) {
    const h = size * Math.sqrt(3) / 2;
    const w = size / 2;
    const SQRT3 = Math.sqrt(3);
    const x0 = view.x, x1 = view.x + view.w, y0 = view.y, y1 = view.y + view.h;
    const odd = (k) => (k % 2 !== 0 ? k : k + 1);

    ctx.setTransform(1, 0, 0, 1, -x0, -y0);
    ctx.strokeStyle = color;
    ctx.lineWidth = 0.5;
    ctx.beginPath();

    // Horizontales y = r·h
    for (let r = Math.max(0, Math.floor(y0 / h)); r <= rows; r++) {
        const y = r * h;
        if (y > Math.min(y1, view.height)) break;
        ctx.moveTo(x0, y);
        ctx.lineTo(x1, y);
    }

    // ↙ x + y/√3 = k·w: cruzan la región si k·w ∈ [x0 + y0/√3, x1 + y1/√3]
    for (let k = odd(Math.max(1, Math.floor((x0 + y0 / SQRT3) / w))); k * w <= x1 + y1 / SQRT3; k += 2) {
        const xi = k * w;
        ctx.moveTo(xi - y0 / SQRT3, y0);
        ctx.lineTo(xi - y1 / SQRT3, y1);
    }

    // ↘ x − y/√3 = k·w: k·w ∈ [x0 − y1/√3, x1 − y0/√3], acotado al contenido
    const kMin = Math.max(Math.ceil(-view.height / SQRT3 / w), Math.floor((x0 - y1 / SQRT3) / w));
    const kEnd = Math.min(Math.floor(view.width / w), Math.ceil((x1 - y0 / SQRT3) / w));
    for (let k = odd(kMin); k <= kEnd; k += 2) {
        const xi = k * w;
        ctx.moveTo(xi + y0 / SQRT3, y0);
        ctx.lineTo(xi + y1 / SQRT3, y1);
    }

    ctx.stroke();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
}

export {VisibleViewport, strokeTriangleGrid};
