/**
 * sw.js — Service worker: la app instalada funciona sin conexión.
 *
 * Va en la raíz porque su alcance es la carpeta desde la que se sirve. Script clásico, sin import.
 *
 * Con conexión, los archivos propios salen siempre de la red (con la caché HTTP de siempre): una
 * versión nueva se ve al publicarla y no hay número de versión que subir. La copia guardada solo se
 * usa si la red falla. Se escribe entera o no se escribe, para no mezclar módulos de dos versiones,
 * y se rehace cuando cambia el Last-Modified de index.html: GitHub Pages lo renueva en cada
 * publicación, aunque el archivo sea el mismo.
 *
 * Al agregar o quitar un archivo que la app carga, actualizar FILES (lo controla check-commit.mjs).
 */
const CACHE = 'automaton-offline';

/** Espera de la red al abrir la app antes de usar la copia: con señal mala puede no fallar nunca. */
const NAVIGATION_TIMEOUT_MS = 4000;

/** './' es index.html. Va aparte porque se guarda último: marca que la copia está completa. */
const INDEX = './';

const FILES = [
    'benchmark.html',
    'manifest.webmanifest',
    'images/favicon.ico',
    'images/icon-192.png',
    'assets/lenia-species.json',
    'assets/lenia3d-species.json',
    'assets/patterns.json',
    'assets/rules.json',
    'scripts/app/automaton-loop.js',
    'scripts/app/automaton.js',
    'scripts/app/edit-coordinator.js',
    'scripts/app/simulator-limiter.js',
    'scripts/app/state-manager.js',
    'scripts/config/lenia-rules.js',
    'scripts/config/mode-palettes.js',
    'scripts/config/palettes.js',
    'scripts/config/pattern-loader.js',
    'scripts/config/patterns.js',
    'scripts/config/random-rules.js',
    'scripts/config/rules-loader.js',
    'scripts/config/rules.js',
    'scripts/config/rules3d.js',
    'scripts/core/cellular-automaton.js',
    'scripts/core/engines/automaton3d-engine.js',
    'scripts/core/engines/automaton3d-step-wasm.js',
    'scripts/core/engines/generations-engine.js',
    'scripts/core/engines/hex-engine.js',
    'scripts/core/engines/langton-engine.js',
    'scripts/core/engines/lenia-engine.js',
    'scripts/core/engines/lenia3d-engine.js',
    'scripts/core/engines/lenia3d-simulation.js',
    'scripts/core/engines/pyramid3d-engine.js',
    'scripts/core/engines/rd2d-engine.js',
    'scripts/core/engines/rhombic3d-engine.js',
    'scripts/core/engines/rule-engine.js',
    'scripts/core/engines/special-engine-manager.js',
    'scripts/core/engines/triangle-engine.js',
    'scripts/core/engines/triangle-step-wasm.js',
    'scripts/core/engines/ulam-warburton-engine.js',
    'scripts/core/engines/wireworld-engine.js',
    'scripts/core/engines/wolfram-engine.js',
    'scripts/core/fft-convolution-3d.js',
    'scripts/core/fft-convolution.js',
    'scripts/core/grid-manager.js',
    'scripts/core/hex-grid-manager.js',
    'scripts/core/neighborhood-calculator.js',
    'scripts/core/stable-tiles.js',
    'scripts/core/triangle-grid-manager.js',
    'scripts/grid-autofit.js',
    'scripts/infrastructure/event-bus.js',
    'scripts/infrastructure/workers/automaton-worker.js',
    'scripts/infrastructure/workers/grid-worker-manager.js',
    'scripts/infrastructure/workers/lenia3d-worker.js',
    'scripts/main.js',
    'scripts/rendering/grid-renderer.js',
    'scripts/rendering/hex-renderer.js',
    'scripts/rendering/lenia3d-renderer.js',
    'scripts/rendering/orbit-camera.js',
    'scripts/rendering/triangle-renderer.js',
    'scripts/rendering/triangle-webgl2-renderer.js',
    'scripts/rendering/visible-viewport.js',
    'scripts/rendering/volume-renderer-base.js',
    'scripts/rendering/volume-shaders.js',
    'scripts/rendering/volume-webgl2-renderer.js',
    'scripts/rendering/wasm-renderer.js',
    'scripts/ui/ca3d-controller.js',
    'scripts/ui/canvas-controller.js',
    'scripts/ui/display-controller.js',
    'scripts/ui/drawing-tool.js',
    'scripts/ui/effects-controller.js',
    'scripts/ui/grid-controller.js',
    'scripts/ui/grid-fit.js',
    'scripts/ui/i18n.js',
    'scripts/ui/import-export-controller.js',
    'scripts/ui/install-controller.js',
    'scripts/ui/lenia-controller.js',
    'scripts/ui/lenia3d-controller.js',
    'scripts/ui/macrocell-codec.js',
    'scripts/ui/mcl-codec.js',
    'scripts/ui/population-chart.js',
    'scripts/ui/responsive-controller.js',
    'scripts/ui/rle-codec.js',
    'scripts/ui/rule-neighborhood-controller.js',
    'scripts/ui/select-menu.js',
    'scripts/ui/selection-manager.js',
    'scripts/ui/special-mode-controller.js',
    'scripts/ui/special-mode-ui.js',
    'scripts/ui/stroke-smoother.js',
    'scripts/ui/ui-controller.js',
    'scripts/ui/welcome-modal.js',
    'scripts/utils/circular-array.js',
    'scripts/utils/config.js',
    'scripts/utils/dirty-set.js',
    'styles/main.css',
];

/** Íconos de Font Awesome. La versión va en la URL: una vez guardados no se vuelven a pedir. */
const FONT_AWESOME = 'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/7.0.1/';
const EXTERNAL = ['css/all.min.css', 'webfonts/fa-solid-900.woff2', 'webfonts/fa-regular-400.woff2',
    'webfonts/fa-brands-400.woff2'].map(path => FONT_AWESOME + path);

const absolute = (path) => new URL(path, self.registration.scope).href;
const INDEX_URL = absolute(INDEX);
const FILE_URLS = new Set([INDEX, ...FILES].map(absolute));
const EXTERNAL_URLS = new Set(EXTERNAL);

/** Páginas que abrieron con la copia: siguen con ella para no mezclar versiones si vuelve la red. */
const offlineClients = new Set();

self.addEventListener('install', (event) => {
    self.skipWaiting();
    event.waitUntil(saveCopy());
});

self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
    const {request} = event;
    if (request.method !== 'GET') return;

    const url = new URL(request.url);
    url.search = url.hash = '';
    const key = url.href === absolute('index.html') ? INDEX_URL : url.href;

    if (EXTERNAL_URLS.has(key)) {
        event.respondWith(fromCopy(key, request));
    } else if (FILE_URLS.has(key)) {
        if (request.mode === 'navigate') event.respondWith(openPage(event, key));
        else if (offlineClients.has(event.clientId)) {
            if (event.resultingClientId) offlineClients.add(event.resultingClientId);   // un worker de esa página
            event.respondWith(fromCopy(key, request));
        } else event.respondWith(fromNetwork(key, request));
    }
});

async function saved(key) {
    return (await caches.open(CACHE)).match(key, {ignoreVary: true});
}

async function fromCopy(key, request) {
    return await saved(key) ?? fetch(request);
}

async function fromNetwork(key, request) {
    try {
        const response = await fetch(request);
        return response.status < 500 ? response : await saved(key) ?? response;
    } catch (error) {
        const copy = await saved(key);
        if (copy) return copy;
        throw error;
    }
}

async function openPage(event, key) {
    const network = fetch(event.request);
    // Se registra antes de esperar: después de responder ya no se puede extender el evento
    event.waitUntil(network.then(response => key === INDEX_URL && response.ok && renewCopy(response.headers.get('Last-Modified')))
        .catch(() => {
        }));

    const copy = await saved(key);
    if (!copy) return network;

    let timer;
    const timeout = new Promise(resolve => {
        timer = setTimeout(resolve, NAVIGATION_TIMEOUT_MS);
    });
    const response = await Promise.race([network.catch(() => null), timeout]);
    clearTimeout(timer);
    if (response && response.status < 500) return response;
    offlineClients.add(event.resultingClientId);
    return copy;
}

async function renewCopy(lastModified) {
    const copy = await saved(INDEX_URL);
    if (copy?.headers.get('Last-Modified') !== lastModified) await saveCopy();
}

/** Baja todo y recién entonces escribe; si falta un archivo queda la copia anterior. */
async function saveCopy() {
    const cache = await caches.open(CACHE);
    const download = async (url, options) => {
        const response = await fetch(url, options);
        if (!response.ok) throw new Error(`${response.status} en ${url}`);
        return [url, response];
    };
    const missing = [];
    for (const url of EXTERNAL_URLS) if (!await cache.match(url, {ignoreVary: true})) missing.push(url);

    const entries = await Promise.all([
        ...missing.map(url => download(url, {mode: 'cors', credentials: 'omit'})),
        // no-cache: revalida, para no guardar un archivo viejo de la caché HTTP
        ...[...FILE_URLS].map(async url => {
            const [, response] = await download(url, {cache: 'no-cache'});
            // Con el cuerpo ya bajado: un corte a mitad de descarga no deja la copia a medias
            const {status, statusText, headers} = response;
            return [url, new Response(await response.blob(), {status, statusText, headers})];
        }),
    ]);
    const index = entries.find(([url]) => url === INDEX_URL);
    await Promise.all(entries.filter(entry => entry !== index).map(([url, response]) => cache.put(url, response)));
    await cache.put(...index);

    for (const {url} of await cache.keys()) {
        if (!FILE_URLS.has(url) && !EXTERNAL_URLS.has(url)) await cache.delete(url);
    }
}
