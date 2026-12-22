/**
 * Lenia3DEngine — Lenia en un cubo toroidal, visto desde el hilo principal.
 *
 * El paso cuesta hasta ~6,5 ms (64³) o 55 ms (128³), según cuánto mundo ocupe la
 * criatura: puede pasar el presupuesto de un frame con el render, así que corre en un
 * worker propio (lenia3d-worker.js → Lenia3DSimulation).
 * Por eso no tiene step() como los demás motores: el bucle pide pasos con
 * requestSteps() y cada respuesta llega por onUpdate con el estado nuevo. Entre una y
 * otra la cámara y la UI siguen libres.
 *
 * `state` es siempre la última respuesta completa: al worker se le devuelven los
 * buffers de la anterior, así el renderer puede volver a subirla cuando haga falta.
 */

/** Pasos sueltos (botón Paso) que se encolan como mucho mientras el worker calcula. */
const MAX_QUEUED_STEPS = 4;

class Lenia3DEngine {
    /**
     * @param {Object} options
     * @param {(reply: {steps: number, batchMs: number}) => void} options.onUpdate — llegó
     *   un estado nuevo; steps = 0 si salió de una edición
     * @param {(message: string) => void} options.onError — el worker falló
     */
    constructor({onUpdate, onError}) {
        this._onUpdate = onUpdate;
        this._onError = onError;
        this.isActive = false;
        this.n = 0;
        this.params = null;
        this.generation = 0;
        this.mass = 0;
        this.center = [0, 0, 0];
        this.kernelTaps = 0;
        /** Estado 0..255, i = x + n·(y + n·z), y máximo por bloque; null hasta la 1ª respuesta. */
        this.state = null;
        this.occupancy = null;
        /** Lado del volumen de `state` (distinto de n mientras se carga un mundo nuevo). */
        this.stateSize = 0;
        this.revision = 0;

        this._spare = null;    // buffers de la respuesta anterior, para devolver al worker
        this._pending = 0;     // mensajes sin responder
        this._quota = 0;       // pasos pedidos por el bucle y todavía no enviados
        this._sent = 0;        // pasos del último pedido
        this._budget = Infinity;
        this._worker = new Worker(new URL('../../infrastructure/workers/lenia3d-worker.js', import.meta.url),
            {type: 'module'});
        this._worker.onmessage = ({data}) => this._receive(data);
        this._worker.onerror = (e) => this._onError(e.message || 'lenia3d-worker');
    }

    // ─── Mundo ────────────────────────────────────────────────────────────

    /** Celdas del cubo (densidad = masa / celdas). */
    get cellCount() {
        return this.n ** 3;
    }

    /**
     * Mundo nuevo de lado `size` con la regla dada: vacío, o con el patrón centrado.
     * @param {{size: number, params: Object, cells?: Object|null}} options
     */
    load({size, params, cells = null}) {
        this.n = size;
        this._setParams(params);
        this.generation = 0;
        this.isActive = true;
        this._post({type: 'load', n: size, params, cells});
    }

    /** Suma un patrón en un lugar al azar, sin borrar lo que hay. */
    add(cells) {
        const center = [0, 0, 0].map(() => Math.floor(Math.random() * this.n));
        this._post({type: 'add', cells, center});
    }

    /**
     * Sopa en una esfera central. Media ~2μ y radio 2R: prende en 9 de 12 especies
     * probadas; más tenue o más chica, se apaga.
     */
    randomize() {
        const {m, R} = this.params;
        this._post({type: 'soup', max: Math.min(1, 4 * m), radius: Math.min(this.n / 2 - 2, 2 * R)});
    }

    setParams(params) {
        this._setParams(params);
        this._post({type: 'rule', params});
    }

    clear() {
        this._post({type: 'clear'});
    }

    // ─── Pasos ────────────────────────────────────────────────────────────

    /** El núcleo (2R + 1) entra en un cubo de lado `size`. */
    fits(R, size = this.n) {
        return 2 * R + 1 <= size;
    }

    /**
     * Pasos que le tocan a este frame (reemplaza lo que quedaba del anterior). El
     * worker hace los que entren en `budget` ms por respuesta; el resto se vuelve a
     * pedir con continueSteps().
     */
    requestSteps(steps, budget) {
        this._quota = steps;
        this._budget = budget;
        this.continueSteps();
    }

    /**
     * Envía los pasos pendientes si el worker está libre.
     * @param {number} [max] — tope: el límite de generaciones pudo acercarse mientras
     *   el worker calculaba
     */
    continueSteps(max = Infinity) {
        this._quota = Math.min(this._quota, max);
        if (this._pending || this._quota <= 0) return;
        this._sent = this._quota;
        this._quota = 0;
        this._post({type: 'run', steps: this._sent, budget: this._budget});
    }

    /** La simulación se detuvo: descarta los pasos sin enviar. */
    cancelSteps() {
        this._quota = 0;
    }

    // ─── Consulta ─────────────────────────────────────────────────────────

    /** Un paso suelto. @returns {boolean} si se envió */
    stepOnce() {
        if (this._pending >= MAX_QUEUED_STEPS) return false;
        this._sent = 1;
        this._post({type: 'run', steps: 1, budget: Infinity});
        return true;
    }

    getPopulation() {
        return Math.round(this.mass);
    }

    getInfo() {
        return {
            size: this.n, wrapX: true, wrapY: true,
            params: this.params, mass: this.mass, kernelTaps: this.kernelTaps,
        };
    }

    deactivate() {
        this.isActive = false;
        this._worker?.terminate();
        this._worker = null;
        this._spare = null;
    }

    // ─── Privados ─────────────────────────────────────────────────────────

    _setParams(params) {
        if (params.R !== this.params?.R) this.kernelTaps = this._countTaps(params.R);
        this.params = params;
    }

    /** Celdas a distancia < R: las del núcleo, como kernelTaps en el 2D. */
    _countTaps(R) {
        let taps = 0;
        for (let z = -R; z <= R; z++) {
            for (let y = -R; y <= R; y++) {
                for (let x = -R; x <= R; x++) if (x * x + y * y + z * z < R * R) taps++;
            }
        }
        return taps;
    }

    _post(message) {
        if (!this._worker) return;
        this._pending++;
        const recycle = this._spare;
        this._spare = null;
        this._worker.postMessage(recycle ? {...message, recycle} : message, recycle ?? []);
    }

    _receive(reply) {
        if (!this._worker) return;
        this._pending--;
        if (reply.error) {
            this._onError(reply.error);
            return;
        }
        if (this.state) this._spare = [this.state.buffer, this.occupancy.buffer];
        this.state = reply.state;
        this.occupancy = reply.occ;
        this.stateSize = reply.n;
        this.mass = reply.mass;
        this.center = reply.center;
        this.generation = reply.generation;
        this.revision++;
        // Lo que no entró en el presupuesto, salvo que un frame nuevo ya haya pedido lo suyo
        if (reply.type === 'run' && !this._quota) this._quota = this._sent - reply.steps;
        this._onUpdate(reply);
    }
}

export {Lenia3DEngine};
