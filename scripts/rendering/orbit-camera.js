/**
 * orbit-camera.js — Cámara orbital alrededor del centro de un volumen.
 *
 * Arrastrar: rotar. Botón derecho o Shift + arrastrar: desplazar. Rueda o pellizco:
 * acercar/alejar. Doble clic: encuadre inicial. Autorrotación opcional.
 * Coordenadas en celdas, eje y hacia arriba. No usa matrices: el renderer arma los
 * rayos con la posición y la base (fwd, right, up).
 *
 * Recibe los eventos de puntero de su propio elemento (la capa WebGL del modo 3D),
 * que tapa a #canvas: el dibujo y el paneo 2D de CanvasController no se disparan.
 */

const norm = (v) => {
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
};
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Aire alrededor del volumen en el encuadre inicial. */
const FRAME_MARGIN = 1.05;

/** Orientación del encuadre inicial, en radianes. */
const HOME_YAW = 0.65;
const HOME_PITCH = 0.42;

/** Ejes de la vista para una orientación. */
function viewAxes(yaw, pitch) {
    const cp = Math.cos(pitch);
    const fwd = [-cp * Math.sin(yaw), -Math.sin(pitch), -cp * Math.cos(yaw)];
    const right = norm(cross(fwd, [0, 1, 0]));
    return {fwd, right, up: cross(right, fwd)};
}

const HOME_AXES = viewAxes(HOME_YAW, HOME_PITCH);

class OrbitCamera {
    /**
     * @param {HTMLElement} element — recibe los eventos de puntero
     * @param {() => void} onChange — la vista cambió (pedir un render)
     */
    constructor(element, onChange) {
        this.el = element;
        this.onChange = onChange;
        this.fov = 45 * Math.PI / 180;
        this.autoRotate = false;
        this.autoRotateSpeed = 0.35; // rad/s
        this._bounds = [64, 64, 64];
        this._pointers = new Map();
        this._listeners = [];
        this.reset();
        this._bind();
    }

    /** Ajusta el encuadre a un volumen nuevo. */
    setBounds(sx, sy, sz) {
        this._bounds = [sx, sy, sz];
        this.reset();
    }

    reset() {
        const [sx, sy, sz] = this._bounds;
        this.target = [sx / 2, sy / 2, sz / 2];
        this.yaw = HOME_YAW;
        this.pitch = HOME_PITCH;
        this.distance = this._fitDistance();
        this._framed = true;
        this.onChange?.();
    }

    /** El lienzo cambió de tamaño: reencuadra, salvo que el usuario ya haya movido la vista. */
    viewportChanged() {
        if (this._framed) this.reset();
    }

    /** @returns {boolean} si la cámara se movió */
    update(dtSeconds) {
        if (!this.autoRotate || this._pointers.size) return false;
        this.yaw += this.autoRotateSpeed * dtSeconds;
        this._framed = false;
        return true;
    }

    /** Base de la cámara para armar rayos. */
    basis() {
        const {fwd, right, up} = viewAxes(this.yaw, this.pitch);
        const pos = this.target.map((t, i) => t - fwd[i] * this.distance);
        return {pos, fwd, right, up, fov: this.fov};
    }

    /**
     * Dirección fija en la escena, en los ejes del volumen. Al arrastrar parece girar el
     * modelo, pero lo que orbita es la cámara: una dirección constante en los ejes del volumen
     * giraría pegada a él. `v` es la dirección en el encuadre inicial, donde ambos coinciden.
     */
    sceneDirection(v) {
        const now = viewAxes(this.yaw, this.pitch);
        const out = [0, 0, 0];
        for (const axis of ['fwd', 'right', 'up']) {
            const home = HOME_AXES[axis];
            const k = v[0] * home[0] + v[1] * home[1] + v[2] * home[2];
            for (let i = 0; i < 3; i++) out[i] += k * now[axis][i];
        }
        return out;
    }

    destroy() {
        for (const [type, fn, opts] of this._listeners) this.el.removeEventListener(type, fn, opts);
        this._listeners = [];
        this._pointers.clear();
        this.onChange = null;
    }

    // =========================================
    // INTERNOS
    // =========================================

    /** Distancia a la que las 8 esquinas del volumen entran en el lienzo, con la orientación actual. */
    _fitDistance() {
        const {fwd, right, up} = this.basis();
        const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        const tanV = Math.tan(this.fov / 2) / FRAME_MARGIN;
        const tanH = tanV * ((this.el.clientWidth || 1) / (this.el.clientHeight || 1));
        let distance = 1;
        for (let c = 0; c < 8; c++) {
            const corner = this._bounds.map((size, axis) => (c >> axis & 1 ? size : -size) / 2);
            const need = Math.max(Math.abs(dot(corner, up)) / tanV, Math.abs(dot(corner, right)) / tanH);
            distance = Math.max(distance, need - dot(corner, fwd));
        }
        return distance;
    }

    _rotate(dx, dy) {
        this._framed = false;
        this.yaw -= dx * 0.008;
        this.pitch = Math.max(-1.5, Math.min(1.5, this.pitch + dy * 0.008));
    }

    _pan(dx, dy) {
        this._framed = false;
        const {right, up} = this.basis();
        // Desplazamiento proporcional a la distancia: el punto bajo el cursor acompaña
        const k = this.distance * 2 * Math.tan(this.fov / 2) / (this.el.clientHeight || 1);
        for (let i = 0; i < 3; i++) this.target[i] += (-dx * right[i] + dy * up[i]) * k;
    }

    _zoom(factor) {
        this._framed = false;
        const max = 6 * Math.max(...this._bounds);
        this.distance = Math.max(1, Math.min(max, this.distance * factor));
    }

    _bind() {
        const el = this.el;
        let mode = null;
        let pinch = 0;
        const on = (type, fn, opts) => {
            el.addEventListener(type, fn, opts);
            this._listeners.push([type, fn, opts]);
        };

        on('contextmenu', (e) => e.preventDefault());
        on('pointerdown', (e) => {
            if (e.button !== 0 && e.button !== 2) return;
            el.setPointerCapture(e.pointerId);
            this._pointers.set(e.pointerId, {x: e.clientX, y: e.clientY});
            mode = (e.button === 2 || e.shiftKey) ? 'pan' : 'rotate';
            el.style.cursor = 'grabbing';
            if (this._pointers.size === 2) {
                const [a, b] = [...this._pointers.values()];
                pinch = Math.hypot(a.x - b.x, a.y - b.y);
            }
        });
        on('pointermove', (e) => {
            const prev = this._pointers.get(e.pointerId);
            if (!prev) return;
            const dx = e.clientX - prev.x;
            const dy = e.clientY - prev.y;
            this._pointers.set(e.pointerId, {x: e.clientX, y: e.clientY});
            if (this._pointers.size === 2) {
                const [a, b] = [...this._pointers.values()];
                const d = Math.hypot(a.x - b.x, a.y - b.y);
                if (pinch > 0 && d > 0) this._zoom(pinch / d);
                pinch = d;
                this._pan(dx / 2, dy / 2);
            } else if (mode === 'pan') {
                this._pan(dx, dy);
            } else {
                this._rotate(dx, dy);
            }
            this.onChange?.();
        });
        const up = (e) => {
            this._pointers.delete(e.pointerId);
            pinch = 0;
            if (!this._pointers.size) el.style.cursor = 'grab';
        };
        on('pointerup', up);
        on('pointercancel', up);
        on('wheel', (e) => {
            // Sin propagar: Alt+rueda en el wrapper cambiaría el zoom 2D (oculto en 3D)
            e.preventDefault();
            e.stopPropagation();
            this._zoom(Math.exp(e.deltaY * 0.0012));
            this.onChange?.();
        }, {passive: false});
        on('dblclick', () => this.reset());
    }
}

export {OrbitCamera};
