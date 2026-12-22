/**
 * ayuda.js — Lo que recibe cada prueba, dentro de la página.
 *
 * Una prueba exporta por defecto `async (p) => salida`. La salida se compara campo por
 * campo contra la otra versión, así que no debe depender del tiempo: avanzar con pasos(n),
 * no con start() y una espera. Lo que sí depende (velocidad) va en `p.datos`, que se
 * muestra sin comparar.
 */

const $ = (id) => {
    const el = document.getElementById(id);
    if (!el) throw new Error(`no existe #${id}`);
    return el;
};

const esperar = (ms) => new Promise(r => setTimeout(r, ms));
const frame = () => new Promise(r => requestAnimationFrame(r));

/** Espera a que se cumpla una condición; falla con su texto si no llega. */
async function hasta(condicion, ms = 10_000) {
    for (const fin = performance.now() + ms; performance.now() < fin; await esperar(30)) {
        if (condicion()) return;
    }
    throw new Error(`no se cumplió en ${ms} ms: ${condicion}`);
}

/** FNV-1a de bytes o números, en hexadecimal: compara estados y dibujos sin guardarlos. */
function huella(valores) {
    let h = 2166136261;
    const bytes = ArrayBuffer.isView(valores)
        ? new Uint8Array(valores.buffer, valores.byteOffset, valores.byteLength) : Uint8Array.from(valores);
    for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 16777619);
    return (h >>> 0).toString(16).padStart(8, '0');
}

class Prueba {
    constructor() {
        this.datos = {};
        this.dibujos = {};
        this.$ = $;
        this.esperar = esperar;
        this.hasta = hasta;
        this.huella = huella;
    }

    /** CellularAutomaton de la app. */
    get a() {
        return window.app.automaton;
    }

    /** Reinicia el azar: antes de cada siembra, para que no dependa de lo que la precede. */
    sembrar(semilla = 1) {
        window.__sembrar(semilla);
    }

    /** Cambia un control como lo haría el usuario. */
    cambiar(id, valor) {
        const el = $(id);
        if (el.type === 'checkbox') el.checked = valor;
        else {
            el.value = valor;
            if (el.tagName === 'SELECT' && el.value !== String(valor)) throw new Error(`#${id} no tiene la opción ${valor}`);
        }
        el.dispatchEvent(new Event('input', {bubbles: true}));
        el.dispatchEvent(new Event('change', {bubbles: true}));
    }

    tecla(key) {
        document.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles: true}));
    }

    visible(id) {
        return $(id).offsetParent !== null;
    }

    /** Entra a un modo con su botón y espera a que esté activo y ubicado. */
    async modo(modo) {
        const boton = document.querySelector(`.mode-btn[data-mode="${modo}"]`);
        if (!boton) throw new Error(`no hay botón para el modo ${modo}`);
        boton.click();
        const activo = () => this.a.specialMode ?? 'standard';
        // Lenia puede abrir en 3D, y Life-like en Generations, según el panel
        await hasta(() => activo().startsWith(modo) || (modo === 'standard' && activo() === 'generations'));
        await this.reposo();
    }

    /** Espera a que el grid y el lienzo dejen de cambiar de tamaño. */
    async reposo() {
        const firma = () => {
            const c = document.getElementById('canvas');
            return [this.a.gridWidth, this.a.gridHeight, this.a.cellSize, c.style.width, c.style.height].join();
        };
        for (let igual = 0, antes = ''; igual < 5;) {
            await esperar(60);
            const ahora = firma();
            igual = ahora === antes ? igual + 1 : 0;
            antes = ahora;
        }
    }

    /**
     * Avanza n generaciones de a una. El modo estándar con grid grande y Lenia 3D calculan en
     * un worker: se espera a que esté listo (si no, el pedido se descarta) y a cada resultado.
     */
    async pasos(n) {
        const {a} = this;
        const asincrono = !a.specialMode || a.specialMode === 'lenia3d';
        for (let i = 0; i < n; i++) {
            if (!a.specialMode && a.worker) await hasta(() => a._workerManager.isAvailable);
            const antes = a.generation;
            a.nextGeneration();
            if (asincrono && a.generation === antes) await hasta(() => a.generation > antes);
        }
    }

    /** Motor especial activo, o null en modo estándar. */
    get motor() {
        const m = this.a.specialMode;
        return m ? this.a[`${m.replace(/-(\w)/g, (_, c) => c.toUpperCase())}Engine`] ?? null : null;
    }

    /** Generación, población y tamaño, con el contenido del grid rectangular en huella. */
    estado() {
        const a = this.a;
        const columnas = this.motor?.stateGrid ?? a.grid;
        return {
            modo: a.specialMode ?? 'standard',
            generacion: a.generation,
            poblacion: a._engineManager.getActivePopulation() ?? a.core.getPopulation(),
            grid: `${a.gridWidth}x${a.gridHeight}`,
            contenido: huella(Uint32Array.from(columnas, c => parseInt(huella(c), 16))),
        };
    }

    /**
     * Huella de lo dibujado, en cualquier modo; el corredor recibe también los píxeles. Los
     * lienzos se leen en la misma tarea que el render: WebGL no conserva el dibujo después.
     */
    dibujo() {
        this.a.render();
        const partes = [], pixeles = [];
        for (const c of document.querySelectorAll('#canvas, #canvas ~ canvas')) {
            if (c.width < 2 || c.height < 2) continue;   // Hex y Triangle dejan #canvas en 1x1
            const copia = new OffscreenCanvas(c.width, c.height).getContext('2d', {willReadFrequently: true});
            copia.drawImage(c, 0, 0);
            const {data} = copia.getImageData(0, 0, c.width, c.height);
            partes.push(`${c.width}x${c.height} ${huella(data)}`);
            pixeles.push(data);
        }
        const clave = partes.join(' | ');
        const webgl = !!this.a.renderer.gl;
        this.dibujos[clave] ??= comprimir(pixeles).then(gzip => ({gzip, webgl}));
        return clave;
    }
}

/** gzip en base64, para devolverle los píxeles al corredor. */
async function comprimir(partes) {
    const blob = await new Response(new Blob(partes).stream().pipeThrough(new CompressionStream('gzip'))).blob();
    const url = await new Promise(r => {
        const lector = new FileReader();
        lector.onload = () => r(lector.result);
        lector.readAsDataURL(blob);
    });
    return url.slice(url.indexOf(',') + 1);
}

/** Entrada del corredor. `app`: la página es la app (no un prototipo). `filtro`: modos pedidos con --velocidad. */
export async function correr(modulo, app, filtro) {
    const p = new Prueba();
    p.filtro = filtro;
    if (app) {
        await hasta(() => window.app?.automaton && window.app.uiController);
        await p.reposo();
    }
    const {default: prueba} = await import(modulo);
    const salida = await prueba(p) ?? {};
    const dibujos = {};
    for (const [clave, promesa] of Object.entries(p.dibujos)) dibujos[clave] = await promesa;
    return {salida, datos: p.datos, dibujos};
}
