/**
 * InstallController — Instalación de la app en el dispositivo (PWA).
 *
 * Registra el service worker (sw.js) y maneja el botón "Instalar app" del panel. Chrome, Edge y
 * Samsung Internet avisan con `beforeinstallprompt` que se puede instalar; iOS no tiene aviso ni
 * API, así que ahí el botón muestra los pasos a mano. Si no se puede instalar, o ya está
 * instalada, el botón no aparece.
 */

const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

/** iPadOS se presenta como Mac: se distingue por la pantalla táctil. */
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

class InstallController {
    constructor() {
        this._prompt = null;
        this._group = document.getElementById('installGroup');
        this._steps = document.getElementById('installSteps');

        // El aviso llega una sola vez y puede ser antes de que la app termine de cargar
        window.addEventListener('beforeinstallprompt', (e) => {
            e.preventDefault();   // sin el cartel propio del navegador: lo abre el botón
            this._prompt = e;
            this._show(true);
        });
        window.addEventListener('appinstalled', () => {
            this._prompt = null;
            this._show(false);
        });
        document.getElementById('installBtn')?.addEventListener('click', () => this._install());

        this._show(isIOS() && !isStandalone());
    }

    /** Se llama con la app ya lista, para que guardar la copia no compita con la carga. */
    registerServiceWorker() {
        navigator.serviceWorker?.register('sw.js')
            .catch(error => console.warn('Sin uso sin conexión: no se registró el service worker:', error));
    }

    async _install() {
        if (!this._prompt) {
            if (this._steps) this._steps.hidden = !this._steps.hidden;
            return;
        }
        const prompt = this._prompt;
        this._prompt = null;   // solo se puede usar una vez; si se cancela, el navegador vuelve a avisar
        this._show(false);
        await prompt.prompt();
    }

    _show(visible) {
        if (this._group) this._group.hidden = !visible;
    }
}

export {InstallController};
