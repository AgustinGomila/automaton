/**
 * lenia3d-worker.js — Corre Lenia3DSimulation fuera del hilo principal. A diferencia
 * de automaton-worker.js es un worker de módulo (`type: 'module'`).
 *
 * Mensajes (los envía Lenia3DEngine):
 *   load  {n, params, cells|null}   mundo nuevo: vacío o con el patrón centrado
 *   add   {cells, center}           suma un patrón a lo que hay
 *   soup  {max, radius}             sopa en una esfera central
 *   rule  {params}                  cambia la regla sin tocar el estado
 *   clear {}                        vacía el mundo
 *   run   {steps, budget}           hasta `steps` pasos o `budget` ms
 * Cada mensaje tiene una respuesta: el estado cuantizado o {error}. Los buffers van
 * y vuelven por transferencia (`recycle`), sin copias.
 */

import {Lenia3DSimulation} from '../../core/engines/lenia3d-simulation.js';
import {AppConfig} from '../../utils/config.js';

const {BLOCK} = AppConfig.LENIA3D;

let sim = null;

/** @returns {{steps: number, stepMs: number}} */
function run({steps: max, budget}) {
    const t0 = performance.now();
    let steps = 0, stepMs = 0;
    do {
        sim.step();
        steps++;
        stepMs = performance.now() - t0;
        // Sin empezar un paso que pasaría el presupuesto
    } while (steps < max && stepMs * (steps + 1) / steps <= budget);
    return {steps, stepMs};
}

const HANDLERS = {
    load({n, params, cells}) {
        if (sim?.n === n) sim.setParams(params);
        else sim = new Lenia3DSimulation(n, params);
        sim.clear();
        if (cells) sim.place(cells);
    },
    add: ({cells, center}) => sim.place(cells, center),
    soup: ({max, radius}) => sim.randomize(max, radius),
    rule: ({params}) => sim.setParams(params),
    clear: () => sim.clear(),
    run,
};

/** El buffer devuelto por el hilo principal si sirve, o uno nuevo. */
function buffer(recycled, length) {
    return recycled?.byteLength === length ? new Uint8Array(recycled) : new Uint8Array(length);
}

onmessage = ({data: msg}) => {
    try {
        const {steps = 0, stepMs = 0} = HANDLERS[msg.type](msg) ?? {};
        const t0 = performance.now();
        const state = buffer(msg.recycle?.[0], sim.n ** 3);
        const occ = buffer(msg.recycle?.[1], (sim.n / BLOCK) ** 3);
        const {mass, center} = sim.snapshot(state, occ);
        postMessage({
            type: msg.type, n: sim.n, state, occ, mass, center, steps, generation: sim.generation,
            batchMs: steps ? stepMs + performance.now() - t0 : 0,
        }, [state.buffer, occ.buffer]);
    } catch (e) {
        postMessage({type: msg.type, error: e.message});
    }
};
