/**
 * SelectMenu — Lista de opciones propia para los <select> en pantallas táctiles.
 *
 * En los celulares el navegador abre los <select> con el selector del sistema (letra grande,
 * pantalla completa, colores ajenos a la app) y ese menú no se puede estilar con CSS. Al tocar
 * uno se muestra en su lugar una lista desplegable con el aspecto de la app. El <select> sigue
 * siendo el dueño del valor: al elegir se le asigna y se emiten `input` y `change`, como haría el
 * navegador. Con mouse y teclado de escritorio se conserva el menú nativo.
 *
 * Escucha en document, así que alcanza también a los <select> que se agreguen después.
 */

/** Movimiento del dedo (px) desde el que el gesto es un desplazamiento y no un toque. */
const TAP_SLOP = 10;
/** Separación (px) entre la lista y el <select>, y mínima entre la lista y el borde de la pantalla. */
const GAP = 4;
const SCREEN_MARGIN = 8;
/** Alto máximo de la lista, en fracción de la pantalla. */
const MAX_HEIGHT_FRACTION = 0.6;

const isTouchDevice = () => matchMedia('(pointer: coarse)').matches;

class SelectMenu {
    constructor() {
        this._dialog = null;
        this._touch = null;

        document.addEventListener('touchstart', (e) => this._onTouchStart(e), {passive: true});
        document.addEventListener('touchend', (e) => this._onTouchEnd(e), {passive: false});
        // Toques que llegan como mouse: lectores de pantalla y etiquetas (<label for>)
        document.addEventListener('mousedown', (e) => {
            if (isTouchDevice() && this._selectOf(e)) e.preventDefault();
        });
        document.addEventListener('click', (e) => {
            const select = isTouchDevice() && this._selectOf(e);
            if (!select) return;
            e.preventDefault();
            this.open(select);
        });
        // La posición se calcula al abrir: si cambia la pantalla, la lista quedaría corrida
        window.addEventListener('resize', () => this.close());
    }

    /** @returns {HTMLSelectElement|null} el <select> habilitado sobre el que ocurrió el evento */
    _selectOf(e) {
        return e.target.closest?.('select:enabled') ?? null;
    }

    _onTouchStart(e) {
        const select = e.touches.length === 1 ? this._selectOf(e) : null;
        const {clientX: x, clientY: y} = e.touches[0];
        this._touch = select && {select, x, y};
    }

    _onTouchEnd(e) {
        const touch = this._touch;
        this._touch = null;
        // No cancelable: el toque solo frenó un desplazamiento en curso
        if (!touch || !e.cancelable) return;
        const {clientX, clientY} = e.changedTouches[0];
        if (Math.hypot(clientX - touch.x, clientY - touch.y) > TAP_SLOP) return;
        e.preventDefault();   // sin mousedown ni click no se abre el selector del sistema
        this.open(touch.select);
    }

    /** @param {HTMLSelectElement} select */
    open(select) {
        this.close();

        const list = document.createElement('div');
        list.className = 'select-menu-list';
        list.setAttribute('role', 'listbox');
        const label = select.getAttribute('aria-label') ?? select.labels[0]?.textContent.trim();
        if (label) list.setAttribute('aria-label', label);
        for (const child of select.children) {
            if (child.tagName === 'OPTGROUP') list.append(this._buildGroup(select, child));
            else if (!child.hidden) list.append(this._buildOption(select, child));
        }

        // <dialog> modal: queda sobre los paneles y se cierra con Escape o el botón Atrás de Android
        const dialog = document.createElement('dialog');
        dialog.className = 'select-menu';
        dialog.append(list);
        dialog.addEventListener('click', (e) => {
            e.stopPropagation();   // para document sería un toque fuera del panel, y lo cerraría
            if (e.target === dialog) this.close();
        });
        dialog.addEventListener('keydown', (e) => e.stopPropagation());   // sin atajos de la app
        dialog.addEventListener('close', () => {
            dialog.remove();
            if (this._dialog === dialog) this._dialog = null;
        });
        document.body.append(dialog);
        this._dialog = dialog;
        dialog.showModal();
        this._place(list, select);
    }

    close() {
        this._dialog?.close();
    }

    _buildGroup(select, optgroup) {
        const group = document.createElement('div');
        group.setAttribute('role', 'group');
        group.setAttribute('aria-label', optgroup.label);
        const title = document.createElement('div');
        title.className = 'select-menu-group';
        title.setAttribute('aria-hidden', 'true');
        title.textContent = optgroup.label;
        const options = [...optgroup.children].filter(o => !o.hidden);
        group.append(title, ...options.map(o => this._buildOption(select, o)));
        return group;
    }

    _buildOption(select, option) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'select-menu-option';
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', String(option.selected));
        item.autofocus = option.selected;
        item.disabled = option.matches(':disabled');
        item.textContent = option.label;
        item.addEventListener('click', () => {
            this.close();
            if (option.selected) return;
            option.selected = true;
            select.dispatchEvent(new Event('input', {bubbles: true}));
            select.dispatchEvent(new Event('change', {bubbles: true}));
        });
        return item;
    }

    /** Debajo del <select> y con su ancho; arriba si ahí no entra y hay más lugar. */
    _place(list, select) {
        const box = select.getBoundingClientRect();
        const {clientWidth: width, clientHeight: height} = this._dialog;
        const below = height - box.bottom - GAP - SCREEN_MARGIN;
        const above = box.top - GAP - SCREEN_MARGIN;
        const wanted = Math.min(list.offsetHeight, height * MAX_HEIGHT_FRACTION);
        const up = below < wanted && above > below;

        list.style.maxHeight = `${Math.min(wanted, up ? above : below)}px`;
        list.style.width = `${box.width}px`;
        list.style.left = `${Math.max(SCREEN_MARGIN, Math.min(box.left, width - box.width - SCREEN_MARGIN))}px`;
        if (up) list.style.bottom = `${height - box.top + GAP}px`;
        else list.style.top = `${box.bottom + GAP}px`;

        const selected = list.querySelector('[aria-selected="true"]');
        if (selected) list.scrollTop = selected.offsetTop - (list.clientHeight - selected.offsetHeight) / 2;
    }
}

export {SelectMenu};
