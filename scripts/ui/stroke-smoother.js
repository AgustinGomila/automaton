/**
 * StrokeSmoother — Suavizado del trazo del pincel con un spline Catmull-Rom centrípeto.
 *
 * El navegador entrega las posiciones del puntero a una tasa limitada (la del mouse,
 * 125–1000 Hz, con getCoalescedEvents(); sin él, una por frame): con movimientos
 * rápidos quedan separadas y unirlas con rectas dibuja un polígono. El spline pasa
 * por cada posición registrada y las une con curvas; la variante centrípeta
 * (α = 0.5) no forma bucles ni sobrepasa los puntos cuando la separación entre
 * muestras cambia (trazo rápido que frena).
 *
 * Trabaja en coordenadas de pantalla (clientX/Y), así que sirve para cualquier
 * geometría de celda: el llamador mapea cada punto a su celda. Los puntos se
 * devuelven a distancia ≤ `step` entre sí, para que no se salteen celdas.
 *
 * El tramo P1→P2 necesita la posición siguiente (P3) para la tangente en P2: cada
 * tramo se dibuja al llegar la muestra siguiente. flush() lo completa sin esperarla
 * (fin del trazo, o el puntero quieto con el botón apretado).
 */

const MAX_POINTS_PER_SEGMENT = 20000;

class StrokeSmoother {
    /**
     * @param {number} step - distancia máxima entre puntos devueltos (px de pantalla)
     */
    constructor(step) {
        this._step = Math.max(0.25, step);
        this._minDist = this._step / 2;   // muestras más cercanas a la anterior se ignoran
        this._pts = [];                   // últimas muestras aceptadas (hasta 3)
        this._pendingDrawn = true;        // ¿ya se dibujó el tramo que termina en la última?
    }

    /** Inicia el trazo en (x, y); el llamador ya dibujó ese punto. */
    begin(x, y) {
        this._pts = [{x, y}];
        this._pendingDrawn = true;
    }

    /**
     * Agrega una muestra del puntero.
     * @returns {{x: number, y: number}[]} puntos a dibujar (el tramo anterior, ya completo)
     */
    add(x, y) {
        const pts = this._pts;
        if (pts.length === 0) {
            this.begin(x, y);
            return [];
        }
        const last = pts[pts.length - 1];
        if (Math.hypot(x - last.x, y - last.y) < this._minDist) return [];

        let out = [];
        // Tramo pendiente pts[n-2] → pts[n-1]: ahora se conoce su P3 (la muestra nueva)
        if (!this._pendingDrawn && pts.length >= 2) {
            const n = pts.length;
            const p0 = n >= 3 ? pts[n - 3] : pts[n - 2];
            out = this._segment(p0, pts[n - 2], pts[n - 1], {x, y});
        }
        pts.push({x, y});
        if (pts.length > 3) pts.shift();
        this._pendingDrawn = false;
        return out;
    }

    /**
     * Dibuja el tramo pendiente sin esperar la muestra siguiente (tangente final hacia
     * la propia muestra). Si el trazo sigue, el tramo siguiente arranca desde ahí.
     * @returns {{x: number, y: number}[]}
     */
    flush() {
        const pts = this._pts;
        if (this._pendingDrawn || pts.length < 2) return [];
        const n = pts.length;
        const p0 = n >= 3 ? pts[n - 3] : pts[n - 2];
        this._pendingDrawn = true;
        return this._segment(p0, pts[n - 2], pts[n - 1], pts[n - 1]);
    }

    /**
     * Tramo P1→P2 del Catmull-Rom centrípeto, como cúbica de Bézier (Yuksel et al.,
     * "Parameterization and applications of Catmull-Rom curves", 2011). Un extremo
     * repetido (P0 = P1 o P3 = P2) usa su control en el propio punto.
     * @returns {{x: number, y: number}[]} puntos de P1 (excluido) a P2 (incluido)
     */
    _segment(p0, p1, p2, p3) {
        const d1 = Math.hypot(p1.x - p0.x, p1.y - p0.y);
        const d2 = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        const d3 = Math.hypot(p3.x - p2.x, p3.y - p2.y);
        const s1 = Math.sqrt(d1), s2 = Math.sqrt(d2), s3 = Math.sqrt(d3);

        let b1 = p1, b2 = p2;
        if (d1 > 1e-6) {
            const k = 3 * s1 * (s1 + s2);
            const c = 2 * d1 + 3 * s1 * s2 + d2;
            b1 = {
                x: (d1 * p2.x - d2 * p0.x + c * p1.x) / k,
                y: (d1 * p2.y - d2 * p0.y + c * p1.y) / k
            };
        }
        if (d3 > 1e-6) {
            const k = 3 * s3 * (s3 + s2);
            const c = 2 * d3 + 3 * s3 * s2 + d2;
            b2 = {
                x: (d3 * p1.x - d2 * p3.x + c * p2.x) / k,
                y: (d3 * p1.y - d2 * p3.y + c * p2.y) / k
            };
        }

        // La velocidad de la Bézier es ≤ 3·(lado más largo del polígono de control):
        // con n = 3·lado/step, cada subtramo mide ≤ step
        const leg = Math.max(
            Math.hypot(b1.x - p1.x, b1.y - p1.y),
            Math.hypot(b2.x - b1.x, b2.y - b1.y),
            Math.hypot(p2.x - b2.x, p2.y - b2.y)
        );
        const n = Math.min(MAX_POINTS_PER_SEGMENT, Math.max(1, Math.ceil(3 * leg / this._step)));
        const out = new Array(n);
        for (let i = 1; i <= n; i++) {
            const t = i / n, u = 1 - t;
            const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
            out[i - 1] = {
                x: a * p1.x + b * b1.x + c * b2.x + d * p2.x,
                y: a * p1.y + b * b1.y + c * b2.y + d * p2.y
            };
        }
        out[n - 1] = {x: p2.x, y: p2.y};   // exacto en la muestra, sin error de redondeo
        return out;
    }
}

export {StrokeSmoother};
