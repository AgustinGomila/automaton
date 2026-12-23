/**
 * Sistema de Internacionalización (i18n) para Autómata Celular
 * Soporta: Español (es) - default, Inglés (en)
 */

class I18n {
    constructor() {
        this.currentLocale = 'es';
        this.fallbackLocale = 'es';
        this.translations = {};
        this.observers = new Set();
        this._initialized = false;

        this._init();
    }

    _init() {
        // Cargar traducciones embebidas
        this._loadTranslations();

        // Detectar idioma preferido
        const savedLocale = localStorage.getItem('automaton-locale');
        const browserLocale = navigator.language?.split('-')[0];
        const detectedLocale = savedLocale || (browserLocale === 'en' ? 'en' : 'es');

        this.setLocale(detectedLocale, false); // false = no actualizar DOM todavía

        console.debug(`🌐 I18n inicializado: ${this.currentLocale}`);
    }

    /**
     * Inicialización completa después de que el DOM esté listo
     * Llamar esto desde main.js o DOMContentLoaded
     */
    initDOM() {
        if (this._initialized) return;

        this._initialized = true;
        this.updateDOM();

        // Escuchar cambios de idioma del selector
        const languageSelect = document.getElementById('languageSelect');
        if (languageSelect) {
            languageSelect.value = this.currentLocale;
            languageSelect.addEventListener('change', (e) => {
                this.setLocale(e.target.value);
            });
        }

        // Banderas del header (desktop)
        for (const btn of document.querySelectorAll('.lang-btn')) {
            btn.addEventListener('click', () => this.setLocale(btn.dataset.locale));
        }
        this._syncLanguageButtons();

        console.debug('🌐 I18n DOM inicializado');
    }

    /**
     * Marca la bandera del idioma activo en el header.
     * @private
     */
    _syncLanguageButtons() {
        if (typeof document === 'undefined') return;
        for (const btn of document.querySelectorAll('.lang-btn')) {
            btn.setAttribute('aria-pressed', String(btn.dataset.locale === this.currentLocale));
        }
    }

    /**
     * Carga todas las traducciones embebidas
     * @private
     */
    _loadTranslations() {
        this.translations = {
            es: {
                // Meta
                'app.title': 'Autómata Celular',
                'app.title.wolfram': 'Autómata Celular - Wolfram R{rule}',
                'app.title.rd2d': 'Autómata Celular - RD-2D',

                // Header
                'header.title': 'Autómata - {ruleName}',
                'header.rules.birth': 'Nacimiento:',
                'header.rules.survival': 'Supervivencia:',
                'header.rules.neighbors': 'vecinos',
                'header.rules.notation': 'Notación:',
                'header.neighborhood': 'Vecindad: {type} (R{radius}) {wrap}',
                'header.coords': 'X: {x}, Y: {y}',

                // Controles principales
                'controls.play': 'Ejecutar',
                'controls.pause': 'Pausar',
                'controls.step': 'Paso',
                'controls.undo': 'Atrás',
                'controls.clear': 'Limpiar',
                'controls.cancel': 'Cancelar',
                'controls.help': 'Ayuda',
                'controls.random': 'Aleatorio',
                'controls.export': 'Exportar',

                // Tooltips
                'tooltip.autosize': 'Ajustar grilla',
                'tooltip.recenter': 'Recentrar vista (doble clic)',
                'tooltip.grid': 'Mostrar/Ocultar Grilla (G)',
                'tooltip.grid.highlights': 'Mostrar/Ocultar líneas resaltadas (H)',
                'tooltip.influence': 'Área de Influencia',
                'tooltip.export': 'Exportar Patrón',
                'tooltip.import': 'Importar Patrón',
                'tooltip.speed.slower': 'Más lento (-)',
                'tooltip.speed.faster': 'Más rápido (+)',
                'tooltip.patterns.rows': 'Alternar 1/2 filas',
                'tooltip.patterns.showAll': 'Mostrar todos los patrones',
                'tooltip.patterns.order': 'Ordenar por células/alfabético',
                'tooltip.patterns.compact': 'Vista compacta',
                'tooltip.bucket': 'Bote de pintura',
                'tooltip.perf': 'Rendimiento (I)',
                'tooltip.perfCopy': 'Copiar datos de rendimiento',
                'tooltip.chart': 'Gráfico de población (P)',

                // Configuración
                'config.title': 'Configuración',
                'config.rules.title': "Reglas",
                'config.rule': 'Regla:',
                'config.rule.custom': 'Personalizada',
                'config.rule.custom.apply': 'Aplicar Regla',
                'config.rule.random': 'Aleatoria',
                'config.rule.random.title': 'Generar una regla al azar y aplicarla',
                'config.rule.hint.digits': 'Un dígito por cantidad de vecinos (ej. 23), o pegá una regla completa (B3/S23).',
                'config.rule.hint.list': 'Hasta {max} vecinos: números y rangos separados por espacios (ej. 34-45 50), o pegá una regla completa.',
                'rule.error.empty': 'Al menos uno de los campos debe contener valores',
                'rule.error.digits': 'Con esta vecindad cada cantidad de vecinos es un dígito (0–{max})',
                'rule.error.token': 'Valor no válido: «{token}». Usa números y rangos como 34-45',
                'rule.error.range': 'Rango invertido: «{token}»',
                'rule.error.max': '{value} supera los {max} vecinos de la vecindad',
                'config.neighborhood': 'Vecindad:',
                'config.neighborhood.title': 'Vecindad',
                'config.neighborhood.moore': 'Moore (8 vecinos)',
                'config.neighborhood.neumann': 'Neumann (4 vecinos)',
                'config.neighborhood.neumann.short': 'vecinos',
                'config.neighborhood.custom': 'Personalizada',
                'config.neighborhood.custom.short': 'Custom',
                'config.neighborhood.grid.label': 'Vecinos activos:',
                'config.neighborhood.grid.hint': 'Clic para activar/desactivar celdas',
                'header.neighborhood.custom': 'Custom ({n} vecinos) {wrap}',
                'config.radius': 'Radio:',
                'config.radius.near': 'Cerca',
                'config.radius.far': 'Lejos',
                'config.grid.title': 'Grilla',
                'config.gridSize': 'Tamaño:',
                'config.gridSize.small': 'Pequeño',
                'config.gridSize.medium': 'Medio',
                'config.gridSize.large': 'Grande',
                'config.gridWidth': 'Ancho',
                'config.gridHeight': 'Alto',
                'config.gridAspectLock': 'Proporción fija',
                'config.gridPresets': 'Presets',
                'notif.grid.resized': 'Grid: {w}×{h}',
                'config.zoom': 'Zoom:',
                'config.wrap': 'Bordes',
                'config.wrap.both': 'Toroidal ∞',
                'config.wrap.horizontal': 'Cilíndrico ↔',
                'config.wrap.vertical': 'Cilíndrico ↕',
                'config.wrap.none': 'Plano □',
                'config.worker': 'Usar Worker (grids >600)',
                'config.effects.title': 'Efectos',
                'config.influence': 'Mostrar área de influencia',
                'config.activity': 'Colorear células activas',
                'config.activity.colors': 'Colores por estado',
                'config.activity.dead': 'Muerto',
                'config.activity.born': 'Naciendo',
                'config.activity.alive': 'Vivo',
                'config.activity.dying': 'Muriendo',
                'config.random.title': 'Aleatorio',
                'config.density': 'Densidad',
                'config.speed': 'Velocidad:',
                'config.speed.slow': 'Lento',
                'config.speed.normal': 'Normal',
                'config.speed.fast': 'Rápido',
                'config.language': 'Idioma:',
                'header.language': 'Idioma',

                // Límites
                'config.limit': 'Límite:',
                'config.limit.none': 'Sin límite',
                'config.limit.generations': 'Generaciones',
                'config.limit.population': 'Población',
                'config.limit.value': 'Valor:',
                'config.limit.low': 'Bajo',
                'config.limit.medium': 'Medio',
                'config.limit.high': 'Alto',

                // Wolfram
                'wolfram.title': 'Wolfram 1D',
                'wolfram.rule': 'Regla (0-255):',
                'wolfram.direction': 'Dirección de evolución',
                'wolfram.vertical': '↓ Vertical (top-down)',
                'wolfram.horizontal': '→ Horizontal (left-right)',
                'wolfram.preset.30': '30 (Caos)',
                'wolfram.preset.90': '90 (Sierpiński)',
                'wolfram.preset.110': '110 (Universal)',
                'wolfram.preset.184': '184 (Tráfico)',
                'wolfram.resetSeed': 'Semilla restablecida',
                'wolfram.vertical.short': 'Vertical',
                'wolfram.horizontal.short': 'Horizontal',
                'wolfram.binary': 'Binario:',
                'wolfram.progress': 'Progreso:',
                'wolfram.neighborhood': 'Wolfram 1D (Vecindad: 3 celdas) {wrap}',

                // RD-2D
                'rd2d.title': 'RD-2D',
                'rd2d.states': '16 estados: [N,S,E,W]',
                'rd2d.rule': 'Regla: XOR de vecinos',
                'rd2d.states.label': 'Estados',
                'rd2d.rule.label': 'Regla',
                'rd2d.neighbors': 'vecinos',
                'rd2d.alive': 'Activas',
                'rd2d.neighborhood': 'RD-2D: Von Neumann (4 vecinos) {wrap}',

                'triangle.title': 'Triangular (ETA)',
                'hex.title': 'Hexagonal',
                'hex.birth': 'Nacimiento',
                'hex.survival': 'Supervivencia',
                'hex.hint': '6 vecinos. Dibuja 2+ células adyacentes.',
                'notif.hex.enabled': 'Modo Hexagonal: {rule}',
                'notif.hex.error': 'Error al cargar el motor hexagonal',
                'app.title.hex': 'Autómata Celular — Hex {rule}',
                'hex.neighborhood': '6 vecinos hexagonales · {wrap}',
                'triangle.rule': 'Regla (0-255):',
                'triangle.preset.50': '50',
                'triangle.preset.98': '98',
                'triangle.preset.106': '106',
                'triangle.preset.122': '122',
                'triangle.preset.210': '210',
                'triangle.preset.214': '214',
                'triangle.neighborhood': 'ETA: Vecindad Triangular (P. Cousin) {wrap}',
                'app.title.triangle': 'Autómata Celular - ETA R{rule}',
                'notif.triangle.enabled': 'Modo Triangular: Regla {rule}',
                'notif.triangle.error': 'Error cargando motor Triangular',
                "triangle.destroboscope": "Destroboscopía",

                // Estadísticas
                'stats.generation': 'Generación',
                'stats.population': 'Población',
                'stats.density': 'Densidad',

                // Patrones
                'patterns.title': 'Patrones',
                'patterns.select': 'Selecciona un patrón',
                'patterns.details': 'Clic en un patrón para seleccionarlo',
                'patterns.rotate': 'Clic derecho para rotar 90°',
                'patterns.mirror': 'Alt + clic derecho para espejar',
                'patterns.mirrored': 'espejado',
                'patterns.cells': 'Células: {count}',
                'patterns.category': 'Categoría: {category}',
                'patterns.export.name': 'Patrón personalizado',
                'patterns.export.description': 'Patrón exportado desde el autómata',

                // Velocidad
                'speed.very_slow': 'Muy Lento',
                'speed.slow': 'Lento',
                'speed.normal': 'Normal',
                'speed.fast': 'Rápido',
                'speed.very_fast': 'Muy Rápido',

                // Modal de instrucciones
                'instructions.title': 'Instrucciones',
                'instructions.draw': 'Clic + arrastrar para dibujar',
                'instructions.erase': 'Ctrl + clic + arrastrar para borrar',
                'instructions.select': 'Shift + arrastrar para seleccionar área',
                'instructions.move': 'Ctrl + arrastrar selección para mover',
                'instructions.copy': 'Ctrl+Shift + arrastrar selección para copiar',
                'instructions.delete': 'Delete para borrar selección',
                'instructions.rotate': 'Clic derecho en patrón para rotar',
                'instructions.cancel': 'Botón "Cancelar" para volver a dibujo libre',
                'instructions.shortcuts': 'Atajos de teclado',
                'instructions.shortcut.space': 'Play/Pausa',
                'instructions.shortcut.plus': 'Aumentar velocidad',
                'instructions.shortcut.minus': 'Reducir velocidad',
                'instructions.shortcut.s': 'Siguiente paso',
                'instructions.shortcut.r': 'Rotar patrón',
                'instructions.shortcut.a': 'Aleatorio',
                'instructions.shortcut.i': 'Performance',
                'instructions.shortcut.p': 'Gráfico de población',
                'instructions.shortcut.b': 'Bote de pintura',
                'instructions.shortcut.c': 'Limpiar',
                'instructions.shortcut.g': 'Mostrar/Ocultar grilla',
                'instructions.shortcut.h': 'Mostrar/Ocultar grilla resaltada',
                'instructions.shortcut.esc': 'Cancelar/Clear',
                'instructions.shortcut.undo': 'Deshacer',
                'instructions.shortcut.redo': 'Rehacer',
                'instructions.shortcut.help': 'Ayuda',
                'instructions.click': 'clic',
                'instructions.drag': 'arrastrar',
                'instructions.draw.suffix': 'para dibujar',
                'instructions.erase.suffix': 'para borrar',
                'instructions.select.suffix': 'para seleccionar área',
                'instructions.move.suffix': 'selección para mover',
                'instructions.copy.suffix': 'selección para copiar',
                'instructions.delete.suffix': 'para borrar selección',
                'instructions.rightClick': 'Clic derecho',
                'instructions.rotate.suffix': 'en patrón para rotar',
                'instructions.mirror.suffix': 'en patrón para espejar',
                'instructions.cancel.prefix': 'Botón',
                'instructions.cancel.suffix': 'para volver a dibujo libre',
                'instructions.pan.suffix': 'para desplazar la cuadrícula',
                'instructions.wheel': 'rueda',
                'instructions.zoom.suffix': 'para hacer zoom en el puntero',

                // Modos
                'mode.freeDraw': 'Modo: Dibujo libre',
                'mode.pattern': 'Modo: Patrón - {name}',

                // Notificaciones
                'notif.randomized': 'Tablero aleatorio: {density}% densidad',
                'notif.undo': 'Deshacer ejecutado',
                'notif.redo': 'Rehacer ejecutado',
                'notif.noUndo': 'No hay acciones para deshacer',
                'notif.noRedo': 'No hay acciones para rehacer',
                'notif.uw.enabled': 'Modo Ulam-Warburton activado',
                'notif.uw.error': 'Error cargando motor Ulam-Warburton',
                'uw.title': 'Ulam-Warburton',
                'uw.description': 'Nace con exactamente 1 vecino ortogonal',
                'uw.neighborhood': 'Ulam-Warburton: Von Neumann (4 vecinos) {wrap}',
                'langton.title': 'Hormiga de Langton',
                'langton.description': 'Agente con reglas de giro por color de celda',

                // WireWorld
                'wireworld.title': 'WireWorld',
                'wireworld.description': '4 estados: vacío, conductor, cabeza y cola de electrón',
                'ca3d.title': 'Autómatas 3D',
                'ca3d.preset': 'Ejemplo:',
                'ca3d.preset.custom': 'Personalizada',
                'ca3d.rule': 'Regla S/B/C/N:',
                'ca3d.rule.hint': 'Supervivencia / Nacimiento / Estados / Vecindad (M = 26 vecinos, VN = 6)',
                'ca3d.size': 'Volumen:',
                'ca3d.radius': 'Radio de siembra:',
                'ca3d.density': 'Densidad de siembra:',
                'ca3d.seed': 'Sembrar',
                'ca3d.scheme': 'Color:',
                'ca3d.scheme.state': 'Por estado',
                'ca3d.scheme.distance': 'Distancia al centro',
                'ca3d.scheme.neighbors': 'Vecinos vivos',
                'ca3d.occlusion': 'Oclusión:',
                'ca3d.autorotate': 'Autorrotar',
                'ca3d.description': 'Arrastrar: rotar · Clic derecho o Shift: desplazar · Rueda: acercar · Doble clic: recentrar',
                'ca3d.states': 'Estados:',
                'ca3d.neighborhood.moore': 'Moore 3D (26 vecinos) · {size}³ {wrap}',
                'ca3d.neighborhood.vn': 'Von Neumann 3D (6 vecinos) · {size}³ {wrap}',
                'ca3d.wrap': 'Bordes toroidales',
                'ca3d.borders': 'Bordes de las celdas',
                'ca3d.cell': 'Celda:',
                'ca3d.cell.cube': 'Cúbica',
                'ca3d.cell.pyramid': 'Piramidal',
                'ca3d.cut': 'Corte:',
                'ca3d.pyramid.rule': 'Regla B/S:',
                'ca3d.pyramid.rule.hint': 'Nacimiento / Supervivencia con 0 a 5 vecinas por cara, o su número (0 a 4095). Con B1 crece; sin B1 queda en lo sembrado',
                'ca3d.pyramid.splittingFlake': 'Copo que se divide',
                'ca3d.pyramid.solidFlake': 'Copo macizo',
                'ca3d.pyramid.hollowFlake': 'Copo hueco',
                'ca3d.pyramid.cavityFlake': 'Copo con cavidades',
                'ca3d.pyramid.facetedCrystal': 'Cristal facetado',
                'ca3d.pyramid.solidCrystal': 'Cristal macizo',
                'ca3d.pyramid.roughCrystal': 'Cristal rugoso',
                'ca3d.pyramid.dentedCrystal': 'Cristal con hendiduras',
                'ca3d.pyramid.flickerBlock': 'Bloque titilante',
                'ca3d.pyramid.oscillatorBlock': 'Bloque con osciladores',
                'ca3d.pyramid.reliefBlock': 'Bloque en relieve',
                'ca3d.pyramid.sparseBlock': 'Bloque ralo',
                'ca3d.neighborhood.pyramid': 'Pirámides (5 vecinas por cara) · {size}³ × 6 {wrap}',
                'ca3d.cell.rhombic': 'Dodecaedro rómbico',
                'ca3d.seedKind': 'Siembra:',
                'ca3d.seedKind.random': 'Al azar',
                'ca3d.seedKind.ship': 'Una nave',
                'ca3d.seedKind.fleet': 'Flota de naves',
                'ca3d.neighborhood.rhombic': 'Dodecaedros rómbicos (12 vecinas) · {size}³ / 2 {wrap}',
                'ca3d.rhombic.rule': 'Regla S/B/C:',
                'ca3d.rhombic.rule.hint': 'Supervivencia / Nacimiento / Estados, con 0 a 12 vecinas. Naciendo con 3 suele haber naves; con 1 crecen cristales',
                'ca3d.rhombic.colony': 'Colonia que larga naves',
                'ca3d.rhombic.shipSoup': 'Sopa con naves',
                'ca3d.rhombic.life3333': 'Vida 3333: nave',
                'ca3d.rhombic.life3333Fleet': 'Vida 3333: flota',
                'ca3d.rhombic.fiveCellShip': 'Nave de 5 celdas',
                'ca3d.rhombic.straightShip': 'Nave recta',
                'ca3d.rhombic.trailShip': 'Nave con estela',
                'ca3d.rhombic.trailFleet': 'Nave con estela: flota',
                'ca3d.rhombic.longShip': 'Nave larga',
                'ca3d.rhombic.foam': 'Espuma',
                'ca3d.rhombic.solidFlake': 'Copo macizo',
                'ca3d.rhombic.triangleCrystal': 'Cristal con triángulos',
                'ca3d.rhombic.beatingFlake': 'Copo que late',
                'ca3d.rhombic.coreFlake': 'Copo con núcleo',
                'ca3d.error.rhombicFormat': 'usá el formato S/B/C, p. ej. 3/3/2',
                'ca3d.error.birthZero': 'no se puede nacer con 0 vecinas (B0)',
                'config.palette': 'Paleta',
                'modebar.label': 'Tipo de autómata',
                'modebar.lifelike': 'Life-like 2D',
                'modebar.lifelike.tip': 'Life-like 2D (reglas B/S y Generaciones)',
                'modebar.wolfram': 'Wolfram 1D',
                'modebar.rd2d': 'RD-2D',
                'modebar.triangle': 'Triangular',
                'modebar.hex': 'Hexagonal',
                'modebar.uw': 'Ulam-Warburton',
                'modebar.langton': 'Langton',
                'modebar.wireworld': 'WireWorld',
                'modebar.ca3d': '3D',
                'palette.classic': 'Clásica',
                'palette.ocean': 'Océano',
                'palette.fire': 'Fuego',
                'palette.forest': 'Bosque',
                'palette.neon': 'Neón',
                'palette.viridis': 'Viridis',
                'palette.mono': 'Monocromo',
                'palette.custom': 'Personalizada',
                'palette.copper': 'Cobre',
                'palette.circuit': 'Circuito',
                'palette.rainbow': 'Arcoíris',
                'app.title.ca3d': 'Autómata Celular — 3D {rule}',
                'notif.ca3d.enabled': 'Modo 3D: {rule}',
                'notif.ca3d.error': 'No se pudo iniciar el modo 3D (requiere WebGL2)',
                'modebar.lenia': 'Lenia',
                'lenia.title': 'Lenia (autómata continuo, 2D y 3D)',
                'lenia.species': 'Especie:',
                'lenia.species.loading': 'Cargando…',
                'lenia.species.custom': 'Regla escrita',
                'lenia.rule': 'Regla:',
                'lenia.rule.hint': 'R radio · T pasos por unidad de tiempo · b anillos · m, s centro y ancho del crecimiento · kn núcleo y gn crecimiento (1–3)',
                'lenia.size': 'Mundo:',
                'lenia.size.auto': 'Auto (según la especie)',
                'lenia.brush': 'Pincel:',
                'lenia.place': 'Colocar',
                'lenia.soup': 'Sopa',
                'lenia.description': 'Estados continuos de 0 a 1. Clic: pincel suave · Ctrl+clic: borrar · especie de la barra de patrones: clic la coloca. Especies de Bert Chan (Chakazul/Lenia, MIT).',
                'lenia.kernel': 'Núcleo:',
                'lenia.growth': 'Crecimiento:',
                'lenia.time': 'Tiempo:',
                'lenia.kn.polynomial': 'polinomial',
                'lenia.kn.exponential': 'exponencial',
                'lenia.kn.step': 'escalón',
                'lenia.kn.life': 'Life',
                'lenia.gn.polynomial': 'polinomial',
                'lenia.gn.gaussian': 'gaussiano',
                'lenia.gn.step': 'escalón',
                'lenia.neighborhood': 'Núcleo radial R={R} ({n} celdas), mundo {size} {wrap}',
                'lenia.error.format': 'usá el formato R=13;T=10;b=1;m=0.15;s=0.015',
                'lenia.error.missing': 'falta {key}',
                'lenia.error.number': '{key} no es un número',
                'lenia.error.radius': 'R debe ser un entero entre {min} y {max}',
                'lenia.error.time': 'T debe estar entre {min} y {max}',
                'lenia.error.sigma': 's debe ser mayor que 0',
                'lenia.error.kernel': 'kn debe ser 1, 2, 3 o 4',
                'lenia.error.growth': 'gn debe ser 1, 2 o 3',
                'lenia.error.peaks': 'b debe ser una lista de hasta 8 valores entre 0 y 1 (p. ej. 1,1/3)',
                'lenia.error.world': 'El núcleo no entra en un mundo de {size}: elegí uno más grande',
                'app.title.lenia': 'Autómata Celular — Lenia {rule}',
                'app.title.lenia3d': 'Autómata Celular — Lenia 3D {rule}',
                'lenia.dims': 'Espacio:',
                'lenia.dims.2': '2D (plano)',
                'lenia.dims.3': '3D (volumen)',
                'lenia3d.size.64': '64³',
                'lenia3d.size.128': '128³ (lento)',
                'lenia3d.add': 'Sumar',
                'lenia3d.add.title': 'Sumar otra criatura en un lugar al azar',
                'lenia3d.view': 'Vista:',
                'lenia3d.view.surface': 'Superficie',
                'lenia3d.view.fog': 'Niebla',
                'lenia3d.iso': 'Umbral:',
                'lenia3d.density': 'Densidad:',
                'lenia3d.cut': 'Corte:',
                'lenia3d.follow': 'Seguir a la criatura',
                'lenia3d.description': 'Cubo toroidal. Arrastrar: rotar · Clic derecho o Shift: desplazar · Rueda: acercar · Doble clic: recentrar. Especies de Bert Chan (Chakazul/Lenia, MIT).',
                'notif.lenia3d.error': 'No se pudo iniciar Lenia 3D (requiere WebGL2 y workers de módulo)',
                'notif.lenia3d.worker': 'Falló el cálculo de Lenia 3D: {message}',
                'instructions.lenia.key.3d': 'En 3D',
                'instructions.lenia.3d': 'La cámara se mueve como en el modo 3D; no se dibuja con el puntero',
                'notif.lenia.enabled': 'Lenia: mundo {size}',
                'notif.lenia.error': 'No se pudo iniciar Lenia',
                'notif.lenia.rule': 'Regla de Lenia: {rule}',
                'notif.lenia.species.error': 'No se pudieron cargar las especies de Lenia: se usa la regla escrita',
                'palette.inferno': 'Inferno',
                'palette.jet': 'Jet',
                'instructions.lenia.title': 'Lenia',
                'instructions.lenia.key.click': 'Clic y arrastrar',
                'instructions.lenia.click': 'Pincel suave (radio del panel)',
                'instructions.lenia.key.ctrl': 'Ctrl + clic',
                'instructions.lenia.ctrl': 'Borrar',
                'instructions.lenia.key.place': 'Clic con una especie',
                'instructions.lenia.place': 'Colocarla con su regla (barra de patrones; R rota)',
                'instructions.lenia.a': 'Sopa aleatoria en el centro',
                'instructions.lenia.c': 'Vaciar el mundo',
                'notif.ca3d.rule': 'Regla 3D: {rule}',
                'notif.ca3d.seeded': 'Volumen sembrado',
                'notif.ca3d.sizeError': 'La GPU no admite un volumen de {size}³',
                'ca3d.error.format': 'usá el formato S/B/C/N, p. ej. 4/4/5/M',
                'ca3d.error.pyramidFormat': 'usá el formato B135/S02 o un número de 0 a 4095',
                'ca3d.error.neighborhood': 'la vecindad debe ser M o VN',
                'ca3d.error.states': 'C debe ser un entero entre 2 y 255',
                'ca3d.error.term': '"{term}" no es un número ni un rango en {field}',
                'ca3d.error.descending': 'rango descendente {term} en {field}',
                'ca3d.error.range': '{value} supera el máximo de vecinos ({max}) en {field}',
                'perf.upload': 'subida',
                'instructions.ca3d.title': 'Modo 3D',
                'instructions.ca3d.key.drag': 'Arrastrar',
                'instructions.ca3d.drag': 'Rotar la cámara',
                'instructions.ca3d.key.pan': 'Clic derecho o Shift + arrastrar',
                'instructions.ca3d.pan': 'Desplazar',
                'instructions.ca3d.key.wheel': 'Rueda o pellizco',
                'instructions.ca3d.wheel': 'Acercar / alejar',
                'instructions.ca3d.key.dblclick': 'Doble clic',
                'instructions.ca3d.dblclick': 'Recentrar la vista (también con el botón de arriba)',
                'instructions.ca3d.g': 'Bordes de las celdas',
                'instructions.ca3d.a': 'Sembrar de nuevo',
                'wireworld.conductor': 'Conductor',
                'wireworld.head': 'Cabeza',
                'wireworld.tail': 'Cola',
                'wireworld.neighborhood': 'Moore 8-vecinos, toroidal {wrap}',
                'wireworld.head_if': 'Cabeza si 1-2 vecinos Cabeza',
                'app.title.wireworld': 'Autómata Celular — WireWorld',
                'notif.wireworld.enabled': 'WireWorld activado',
                'notif.wireworld.error': 'Error al cargar el motor WireWorld',

                // Generations
                'generations.enable': 'Modo Generaciones (C>2)',
                'generations.states.label': 'Estados',
                'generations.states.hint': 'Generaciones',
                'app.title.generations': 'Autómata Celular — Generations {rule}',
                'notif.generations.enabled': 'Generaciones activado: {rule}',
                'notif.generations.error': 'Error al cargar el motor Generaciones',
                'langton.rule': 'Regla (L/R/N/U):',
                'langton.presets': 'Presets:',
                'langton.antCount': 'Hormigas:',
                'langton.header.colors': 'Colores',
                'langton.neighborhood': 'Langton: agente toroidal {wrap}',
                'langton.custom': 'personalizado',
                'langton.preset': 'predefinido',
                'app.title.langton': 'Autómata Celular - Langton "{rule}"',
                'notif.langton.enabled': 'Hormiga de Langton activada',
                'notif.langton.error': 'Error al cargar el motor Langton',
                'app.title.uw': 'Autómata Celular - Ulam-Warburton',
                'notif.wolfram.enabled': 'Modo Wolfram: Regla {rule}',
                'notif.rd2d.enabled': 'Modo RD-2D: 16 estados activado',
                'notif.standard.enabled': 'Modo 2D estándar',
                'notif.pattern.exported': 'Patrón exportado correctamente',
                'notif.pattern.importedMCLPartial': 'Patrón MCL de {game} importado como binario (estado > 0 = viva)',
                'notif.pattern.importedWireworld': 'Circuito WireWorld de {width}×{height} importado',
                'notif.pattern.tooLarge': 'El patrón mide {width}×{height}; el grid admite hasta {max}×{max}',
                'notif.pattern.empty': 'No hay patrón para exportar',
                'notif.pattern.imported': 'Patrón importado correctamente',
                'notif.pattern.invalidFormat': 'Formato de archivo no reconocido (.rle, .mc, .mcl o .json)',
                'notif.pattern.importError': 'Error al importar el patrón',
                'notif.rd2d.error': 'Error cargando motor RD-2D',
                'notif.wolfram.error': 'Error cargando motor Wolfram',
                'notif.automata.error': 'Error: Autómata no listo',
                'notif.rule.enabled': 'Regla {rule} activada',
                'notif.rule.error': 'Error en regla: {message}',
                'notif.pattern.importedWithRule': 'Patrón importado con la regla {rule}',
                'notif.pattern.ruleUnsupported': 'Patrón importado; la regla {rule} no está soportada y se mantiene la actual',
                'notif.pattern.ruleNotApplied': 'Patrón importado; la regla {rule} no se aplica en este modo',
                'rule.import.unsupported': 'Regla no soportada: {rule}',
                'notif.rule.countsDropped': 'La vecindad tiene {max} vecinos: se quitaron de los campos B/S los conteos {values}',
                'notif.rule.pasted': 'Regla pegada: {rule}',
                'notif.rule.pasteUnsupported': 'La regla pegada {rule} no está soportada; se mantiene la actual',
                'notif.rule.pasteNotApplied': 'La regla pegada {rule} no se aplica en este modo',

                // Footer
                'footer.github': 'Código en GitHub',
                'footer.benchmark': '',

                // Botones móviles
                'mobile.close': 'Cerrar',
                'mobile.menu': 'Menú',

                // Instalación de la app
                'install.button': 'Instalar app',
                'install.ios': 'En el navegador, tocá Compartir y después «Agregar a inicio».',

                // Diálogos
                'confirm.resize': 'Cambiar el tamaño detendrá la simulación. ¿Continuar?',

                // Modal de bienvenida
                'welcome.title': '¡Bienvenido al Autómata Celular!',
                'welcome.subtitle': 'Un simulador interactivo de reglas de autómatas celulares en tiempo real.',
                'welcome.section.header.title': 'Barra superior — Reglas y herramientas',
                'welcome.section.header.text': 'Muestra la regla activa, información de vecindad y opciones de visibilidad de la cuadrícula. Debajo, la fila de modos elige el tipo de autómata: Life-like 2D, los especiales (Wolfram, Hexagonal, Langton, WireWorld…) o 3D.',
                'welcome.section.panel.title': 'Panel izquierdo — Configuración',
                'welcome.section.panel.text': 'Las opciones del modo elegido (reglas, o el panel propio de cada modo especial), vecindad, velocidad, tamaño de la grilla, zoom, efectos y paletas.',
                'welcome.section.patterns.title': 'Barra inferior — Patrones y controles',
                'welcome.section.patterns.text': 'Biblioteca de patrones predefinidos, controles de ejecución (play / pausa / paso), velocidad, y accesos directos a importar y exportar patrones.',
                'welcome.section.quickstart.title': 'Empezar rápido',
                'welcome.section.quickstart.text': 'Dibujá algo en el tablero con el mouse, o presioná <kbd>A</kbd> para llenarlo al azar, y luego tocá <kbd>Espacio</kbd> para ver cómo evoluciona.',
                'welcome.dontshow': 'No volver a mostrar',
                'welcome.close': 'Comenzar',
            },

            en: {
                // Meta
                'app.title': 'Cellular Automaton',
                'app.title.wolfram': 'Cellular Automaton - Wolfram R{rule}',
                'app.title.rd2d': 'Cellular Automaton - RD-2D',

                // Header
                'header.title': 'Automaton - {ruleName}',
                'header.rules.birth': 'Birth:',
                'header.rules.survival': 'Survival:',
                'header.rules.neighbors': 'neighbors',
                'header.rules.notation': 'Notation:',
                'header.neighborhood': 'Neighborhood: {type} (R{radius}) {wrap}',
                'header.coords': 'X: {x}, Y: {y}',

                // Controles principales
                'controls.play': 'Play',
                'controls.pause': 'Pause',
                'controls.step': 'Step',
                'controls.undo': 'Undo',
                'controls.clear': 'Clear',
                'controls.cancel': 'Cancel',
                'controls.help': 'Help',
                'controls.random': 'Random',
                'controls.export': 'Export',

                // Tooltips
                'tooltip.autosize': 'Grid autosize',
                'tooltip.recenter': 'Recenter view (double click)',
                'tooltip.grid': 'Show/Hide Grid (G)',
                'tooltip.grid.highlights': 'Show/Hide Highlight lines (H)',
                'tooltip.influence': 'Influence Area',
                'tooltip.export': 'Export Pattern',
                'tooltip.import': 'Import Pattern',
                'tooltip.speed.slower': 'Slower (-)',
                'tooltip.speed.faster': 'Faster (+)',
                'tooltip.patterns.rows': 'Toggle 1/2 rows',
                'tooltip.patterns.showAll': 'Show all patterns',
                'tooltip.patterns.order': 'Order by cellular amount/alphabetic',
                'tooltip.patterns.compact': 'Compact view',
                'tooltip.bucket': 'Paint bucket',
                'tooltip.perf': 'Performance (I)',
                'tooltip.perfCopy': 'Copy performance data',
                'tooltip.chart': 'Population chart (P)',

                // Configuración
                'config.title': 'Configuration',
                'config.rules.title': "Rules",
                'config.rule': 'Rule:',
                'config.rule.custom': 'Custom',
                'config.rule.custom.apply': 'Apply Rule',
                'config.rule.random': 'Random',
                'config.rule.random.title': 'Generate a random rule and apply it',
                'config.rule.hint.digits': 'One digit per neighbor count (e.g. 23), or paste a full rule (B3/S23).',
                'config.rule.hint.list': 'Up to {max} neighbors: numbers and ranges separated by spaces (e.g. 34-45 50), or paste a full rule.',
                'rule.error.empty': 'At least one field must contain values',
                'rule.error.digits': 'With this neighborhood each neighbor count is a single digit (0–{max})',
                'rule.error.token': 'Invalid value: "{token}". Use numbers and ranges like 34-45',
                'rule.error.range': 'Reversed range: "{token}"',
                'rule.error.max': '{value} exceeds the neighborhood\'s {max} neighbors',
                'config.neighborhood': 'Neighborhood:',
                'config.neighborhood.title': 'Neighborhood',
                'config.neighborhood.moore': 'Moore (8 neighbors)',
                'config.neighborhood.neumann': 'Neumann (4 neighbors)',
                'config.neighborhood.neumann.short': 'neighbors',
                'config.neighborhood.custom': 'Custom',
                'config.neighborhood.custom.short': 'Custom',
                'config.neighborhood.grid.label': 'Active neighbors:',
                'config.neighborhood.grid.hint': 'Click to toggle cells',
                'header.neighborhood.custom': 'Custom ({n} neighbors) {wrap}',
                'config.radius': 'Radius:',
                'config.radius.near': 'Near',
                'config.radius.far': 'Far',
                'config.grid.title': 'Grid',
                'config.gridSize': 'Size:',
                'config.gridSize.small': 'Small',
                'config.gridSize.medium': 'Medium',
                'config.gridSize.large': 'Large',
                'config.gridWidth': 'Width',
                'config.gridHeight': 'Height',
                'config.gridAspectLock': 'Lock ratio',
                'config.gridPresets': 'Presets',
                'notif.grid.resized': 'Grid: {w}×{h}',
                'config.zoom': 'Zoom:',
                'config.wrap': 'Edges',
                'config.wrap.both': 'Toroidal ∞',
                'config.wrap.horizontal': 'Cylindrical ↔',
                'config.wrap.vertical': 'Cylindrical ↕',
                'config.wrap.none': 'Flat □',
                'config.worker': 'Use Worker (grids >600)',
                'config.effects.title': 'Effects',
                'config.influence': 'Show influence area',
                'config.activity': 'Color active cells',
                'config.activity.colors': 'Colors by state',
                'config.activity.dead': 'Dead',
                'config.activity.born': 'Born',
                'config.activity.alive': 'Alive',
                'config.activity.dying': 'Dying',
                'config.random.title': 'Random',
                'config.density': 'Density',
                'config.speed': 'Speed:',
                'config.speed.slow': 'Slow',
                'config.speed.normal': 'Normal',
                'config.speed.fast': 'Fast',
                'config.language': 'Language:',
                'header.language': 'Language',

                // Límites
                'config.limit': 'Limit:',
                'config.limit.none': 'No limit',
                'config.limit.generations': 'Generations',
                'config.limit.population': 'Population',
                'config.limit.value': 'Value:',
                'config.limit.low': 'Low',
                'config.limit.medium': 'Medium',
                'config.limit.high': 'High',

                // Wolfram
                'wolfram.title': 'Wolfram 1D',
                'wolfram.rule': 'Rule (0-255):',
                'wolfram.direction': 'Evolution direction',
                'wolfram.vertical': '↓ Vertical (top-down)',
                'wolfram.horizontal': '→ Horizontal (left-right)',
                'wolfram.preset.30': '30 (Chaos)',
                'wolfram.preset.90': '90 (Sierpiński)',
                'wolfram.preset.110': '110 (Universal)',
                'wolfram.preset.184': '184 (Traffic)',
                'wolfram.resetSeed': 'Seed reset',
                'wolfram.vertical.short': 'Vertical',
                'wolfram.horizontal.short': 'Horizontal',
                'wolfram.binary': 'Binary:',
                'wolfram.progress': 'Progress:',
                'wolfram.neighborhood': 'Wolfram 1D (Neighborhood: 3 cells) {wrap}',

                // RD-2D
                'rd2d.title': 'RD-2D',
                'rd2d.states': '16 states: [N,S,E,W]',
                'rd2d.rule': 'Rule: XOR of neighbors',
                'rd2d.states.label': 'States',
                'rd2d.rule.label': 'Rule',
                'rd2d.neighbors': 'neighbors',
                'rd2d.alive': 'Alive',
                'rd2d.neighborhood': 'RD-2D: Von Neumann (4 neighbors) {wrap}',

                'triangle.title': 'Triangular (ETA)',
                'hex.title': 'Hexagonal',
                'hex.birth': 'Birth',
                'hex.survival': 'Survival',
                'hex.hint': '6 neighbors. Draw 2+ adjacent cells.',
                'notif.hex.enabled': 'Hexagonal Mode: {rule}',
                'notif.hex.error': 'Error loading Hexagonal engine',
                'app.title.hex': 'Cellular Automaton — Hex {rule}',
                'hex.neighborhood': '6 hexagonal neighbors · {wrap}',
                'triangle.rule': 'Rule (0-255):',
                'triangle.preset.50': '50',
                'triangle.preset.98': '98',
                'triangle.preset.106': '106',
                'triangle.preset.122': '122',
                'triangle.preset.210': '210',
                'triangle.preset.214': '214',
                'triangle.neighborhood': 'ETA: Triangular Neighborhood (P. Cousin) {wrap}',
                'app.title.triangle': 'Cellular Automaton - ETA R{rule}',
                'notif.triangle.enabled': 'Triangular Mode: Rule {rule}',
                'notif.triangle.error': 'Error loading Triangular engine',
                "triangle.destroboscope": "Destroboscopy",

                // Estadísticas
                'stats.generation': 'Generation',
                'stats.population': 'Population',
                'stats.density': 'Density',

                // Patrones
                'patterns.title': 'Patterns',
                'patterns.select': 'Select a pattern',
                'patterns.details': 'Click a pattern to select it',
                'patterns.rotate': 'Right-click to rotate 90°',
                'patterns.mirror': 'Alt + right-click to mirror',
                'patterns.mirrored': 'mirrored',
                'patterns.cells': 'Cells: {count}',
                'patterns.category': 'Category: {category}',
                'patterns.export.name': 'Custom pattern',
                'patterns.export.description': 'Pattern exported from the automaton',

                // Velocidad
                'speed.very_slow': 'Very slow',
                'speed.slow': 'Slow',
                'speed.normal': 'Normal',
                'speed.fast': 'Fast',
                'speed.very_fast': 'Very fast',

                // Modal de instrucciones
                'instructions.title': 'Instructions',
                'instructions.draw': 'Click + drag to draw',
                'instructions.erase': 'Ctrl + click + drag to erase',
                'instructions.select': 'Shift + drag to select area',
                'instructions.move': 'Ctrl + drag selection to move',
                'instructions.copy': 'Ctrl+Shift + drag selection to copy',
                'instructions.delete': 'Delete to remove selection',
                'instructions.rotate': 'Right-click on pattern to rotate',
                'instructions.cancel': '"Cancel" button to return to free draw',
                'instructions.shortcuts': 'Keyboard shortcuts',
                'instructions.shortcut.space': 'Play/Pause',
                'instructions.shortcut.plus': 'Increase speed',
                'instructions.shortcut.minus': 'Decrease speed',
                'instructions.shortcut.s': 'Next step',
                'instructions.shortcut.r': 'Rotate pattern',
                'instructions.shortcut.a': 'Random',
                'instructions.shortcut.i': 'Performance',
                'instructions.shortcut.p': 'Population chart',
                'instructions.shortcut.b': 'Bucket fill tool',
                'instructions.shortcut.c': 'Clear',
                'instructions.shortcut.g': 'Toggle grid',
                'instructions.shortcut.h': 'Toggle grid highlight',
                'instructions.shortcut.esc': 'Cancel/Clear',
                'instructions.shortcut.undo': 'Undo',
                'instructions.shortcut.redo': 'Redo',
                'instructions.shortcut.help': 'Help',
                'instructions.click': 'click',
                'instructions.drag': 'drag',
                'instructions.draw.suffix': 'to draw',
                'instructions.erase.suffix': 'to erase',
                'instructions.select.suffix': 'to select area',
                'instructions.move.suffix': 'selection to move',
                'instructions.copy.suffix': 'selection to copy',
                'instructions.delete.suffix': 'to delete selection',
                'instructions.rightClick': 'Right click',
                'instructions.rotate.suffix': 'on pattern to rotate',
                'instructions.mirror.suffix': 'on pattern to mirror',
                'instructions.cancel.prefix': 'Button',
                'instructions.cancel.suffix': 'to return to free draw',
                'instructions.pan.suffix': 'to pan the grid',
                'instructions.wheel': 'wheel',
                'instructions.zoom.suffix': 'to zoom at the pointer',

                // Modos
                'mode.freeDraw': 'Mode: Free draw',
                'mode.pattern': 'Mode: Pattern - {name}',

                // Notificaciones
                'notif.randomized': 'Random board: {density}% density',
                'notif.undo': 'Undo executed',
                'notif.redo': 'Redo executed',
                'notif.noUndo': 'No actions to undo',
                'notif.noRedo': 'No actions to redo',
                'notif.uw.enabled': 'Ulam-Warburton mode active',
                'notif.uw.error': 'Error loading Ulam-Warburton engine',
                'uw.title': 'Ulam-Warburton',
                'uw.description': 'Born with exactly 1 orthogonal neighbor',
                'uw.neighborhood': 'Ulam-Warburton: Von Neumann (4 neighbors) {wrap}',
                'app.title.uw': 'Cellular Automaton - Ulam-Warburton',
                'langton.title': "Langton's Ant",
                'langton.description': 'Agent with turning rules per cell color',

                // WireWorld
                'wireworld.title': 'WireWorld',
                'wireworld.description': '4 states: empty, conductor, electron head & tail',
                'ca3d.title': '3D Automata',
                'ca3d.preset': 'Example:',
                'ca3d.preset.custom': 'Custom',
                'ca3d.rule': 'Rule S/B/C/N:',
                'ca3d.rule.hint': 'Survival / Birth / States / Neighborhood (M = 26 neighbors, VN = 6)',
                'ca3d.size': 'Volume:',
                'ca3d.radius': 'Seed radius:',
                'ca3d.density': 'Seed density:',
                'ca3d.seed': 'Seed',
                'ca3d.scheme': 'Color:',
                'ca3d.scheme.state': 'By state',
                'ca3d.scheme.distance': 'Distance to center',
                'ca3d.scheme.neighbors': 'Live neighbors',
                'ca3d.occlusion': 'Occlusion:',
                'ca3d.autorotate': 'Auto-rotate',
                'ca3d.description': 'Drag: rotate · Right click or Shift: pan · Wheel: zoom · Double click: recenter',
                'ca3d.states': 'States:',
                'ca3d.neighborhood.moore': '3D Moore (26 neighbors) · {size}³ {wrap}',
                'ca3d.neighborhood.vn': '3D von Neumann (6 neighbors) · {size}³ {wrap}',
                'ca3d.wrap': 'Toroidal edges',
                'ca3d.borders': 'Cell edges',
                'ca3d.cell': 'Cell:',
                'ca3d.cell.cube': 'Cubic',
                'ca3d.cell.pyramid': 'Pyramidal',
                'ca3d.cut': 'Cut:',
                'ca3d.pyramid.rule': 'Rule B/S:',
                'ca3d.pyramid.rule.hint': 'Birth / Survival with 0 to 5 face neighbors, or its number (0 to 4095). With B1 it grows; without B1 it stays where seeded',
                'ca3d.pyramid.splittingFlake': 'Splitting flake',
                'ca3d.pyramid.solidFlake': 'Solid flake',
                'ca3d.pyramid.hollowFlake': 'Hollow flake',
                'ca3d.pyramid.cavityFlake': 'Flake with cavities',
                'ca3d.pyramid.facetedCrystal': 'Faceted crystal',
                'ca3d.pyramid.solidCrystal': 'Solid crystal',
                'ca3d.pyramid.roughCrystal': 'Rough crystal',
                'ca3d.pyramid.dentedCrystal': 'Dented crystal',
                'ca3d.pyramid.flickerBlock': 'Flickering block',
                'ca3d.pyramid.oscillatorBlock': 'Oscillator block',
                'ca3d.pyramid.reliefBlock': 'Relief block',
                'ca3d.pyramid.sparseBlock': 'Sparse block',
                'ca3d.neighborhood.pyramid': 'Pyramids (5 face neighbors) · {size}³ × 6 {wrap}',
                'ca3d.cell.rhombic': 'Rhombic dodecahedron',
                'ca3d.seedKind': 'Seeding:',
                'ca3d.seedKind.random': 'Random',
                'ca3d.seedKind.ship': 'One ship',
                'ca3d.seedKind.fleet': 'Fleet of ships',
                'ca3d.neighborhood.rhombic': 'Rhombic dodecahedra (12 neighbors) · {size}³ / 2 {wrap}',
                'ca3d.rhombic.rule': 'Rule S/B/C:',
                'ca3d.rhombic.rule.hint': 'Survival / Birth / States, with 0 to 12 neighbors. Birth on 3 often has ships; birth on 1 grows crystals',
                'ca3d.rhombic.colony': 'Colony launching ships',
                'ca3d.rhombic.shipSoup': 'Soup with ships',
                'ca3d.rhombic.life3333': 'Life 3333: ship',
                'ca3d.rhombic.life3333Fleet': 'Life 3333: fleet',
                'ca3d.rhombic.fiveCellShip': '5-cell ship',
                'ca3d.rhombic.straightShip': 'Straight ship',
                'ca3d.rhombic.trailShip': 'Ship with trail',
                'ca3d.rhombic.trailFleet': 'Ship with trail: fleet',
                'ca3d.rhombic.longShip': 'Long ship',
                'ca3d.rhombic.foam': 'Foam',
                'ca3d.rhombic.solidFlake': 'Solid flake',
                'ca3d.rhombic.triangleCrystal': 'Crystal with triangles',
                'ca3d.rhombic.beatingFlake': 'Beating flake',
                'ca3d.rhombic.coreFlake': 'Flake with core',
                'ca3d.error.rhombicFormat': 'use the S/B/C format, e.g. 3/3/2',
                'ca3d.error.birthZero': 'birth with 0 neighbors (B0) is not allowed',
                'config.palette': 'Palette',
                'modebar.label': 'Automaton type',
                'modebar.lifelike': 'Life-like 2D',
                'modebar.lifelike.tip': 'Life-like 2D (B/S rules and Generations)',
                'modebar.wolfram': 'Wolfram 1D',
                'modebar.rd2d': 'RD-2D',
                'modebar.triangle': 'Triangular',
                'modebar.hex': 'Hexagonal',
                'modebar.uw': 'Ulam-Warburton',
                'modebar.langton': 'Langton',
                'modebar.wireworld': 'WireWorld',
                'modebar.ca3d': '3D',
                'palette.classic': 'Classic',
                'palette.ocean': 'Ocean',
                'palette.fire': 'Fire',
                'palette.forest': 'Forest',
                'palette.neon': 'Neon',
                'palette.viridis': 'Viridis',
                'palette.mono': 'Monochrome',
                'palette.custom': 'Custom',
                'palette.copper': 'Copper',
                'palette.circuit': 'Circuit',
                'palette.rainbow': 'Rainbow',
                'app.title.ca3d': 'Cellular Automaton — 3D {rule}',
                'notif.ca3d.enabled': '3D mode: {rule}',
                'notif.ca3d.error': 'Could not start 3D mode (WebGL2 required)',
                'modebar.lenia': 'Lenia',
                'lenia.title': 'Lenia (continuous automaton, 2D and 3D)',
                'lenia.species': 'Species:',
                'lenia.species.loading': 'Loading…',
                'lenia.species.custom': 'Typed rule',
                'lenia.rule': 'Rule:',
                'lenia.rule.hint': 'R radius · T steps per time unit · b rings · m, s growth center and width · kn kernel and gn growth (1–3)',
                'lenia.size': 'World:',
                'lenia.size.auto': 'Auto (from the species)',
                'lenia.brush': 'Brush:',
                'lenia.place': 'Place',
                'lenia.soup': 'Soup',
                'lenia.description': 'Continuous states from 0 to 1. Click: soft brush · Ctrl+click: erase · species from the patterns bar: click places it. Species by Bert Chan (Chakazul/Lenia, MIT).',
                'lenia.kernel': 'Kernel:',
                'lenia.growth': 'Growth:',
                'lenia.time': 'Time:',
                'lenia.kn.polynomial': 'polynomial',
                'lenia.kn.exponential': 'exponential',
                'lenia.kn.step': 'step',
                'lenia.kn.life': 'Life',
                'lenia.gn.polynomial': 'polynomial',
                'lenia.gn.gaussian': 'gaussian',
                'lenia.gn.step': 'step',
                'lenia.neighborhood': 'Radial kernel R={R} ({n} cells), {size} world, {wrap}',
                'lenia.error.format': 'use the format R=13;T=10;b=1;m=0.15;s=0.015',
                'lenia.error.missing': '{key} is missing',
                'lenia.error.number': '{key} is not a number',
                'lenia.error.radius': 'R must be an integer between {min} and {max}',
                'lenia.error.time': 'T must be between {min} and {max}',
                'lenia.error.sigma': 's must be greater than 0',
                'lenia.error.kernel': 'kn must be 1, 2, 3 or 4',
                'lenia.error.growth': 'gn must be 1, 2 or 3',
                'lenia.error.peaks': 'b must be a list of up to 8 values between 0 and 1 (e.g. 1,1/3)',
                'lenia.error.world': 'The kernel does not fit in a {size} world: choose a larger one',
                'app.title.lenia': 'Cellular Automaton — Lenia {rule}',
                'app.title.lenia3d': 'Cellular Automaton — Lenia 3D {rule}',
                'lenia.dims': 'Space:',
                'lenia.dims.2': '2D (plane)',
                'lenia.dims.3': '3D (volume)',
                'lenia3d.size.64': '64³',
                'lenia3d.size.128': '128³ (slow)',
                'lenia3d.add': 'Add',
                'lenia3d.add.title': 'Add another creature at a random place',
                'lenia3d.view': 'View:',
                'lenia3d.view.surface': 'Surface',
                'lenia3d.view.fog': 'Fog',
                'lenia3d.iso': 'Threshold:',
                'lenia3d.density': 'Density:',
                'lenia3d.cut': 'Cut:',
                'lenia3d.follow': 'Follow the creature',
                'lenia3d.description': 'Toroidal cube. Drag: rotate · Right click or Shift: pan · Wheel: zoom · Double click: recenter. Species by Bert Chan (Chakazul/Lenia, MIT).',
                'notif.lenia3d.error': 'Could not start Lenia 3D (WebGL2 and module workers required)',
                'notif.lenia3d.worker': 'Lenia 3D computation failed: {message}',
                'instructions.lenia.key.3d': 'In 3D',
                'instructions.lenia.3d': 'The camera moves as in 3D mode; there is no drawing with the pointer',
                'notif.lenia.enabled': 'Lenia: {size} world',
                'notif.lenia.error': 'Could not start Lenia',
                'notif.lenia.rule': 'Lenia rule: {rule}',
                'notif.lenia.species.error': 'Could not load the Lenia species: using the typed rule',
                'palette.inferno': 'Inferno',
                'palette.jet': 'Jet',
                'instructions.lenia.title': 'Lenia',
                'instructions.lenia.key.click': 'Click and drag',
                'instructions.lenia.click': 'Soft brush (panel radius)',
                'instructions.lenia.key.ctrl': 'Ctrl + click',
                'instructions.lenia.ctrl': 'Erase',
                'instructions.lenia.key.place': 'Click with a species',
                'instructions.lenia.place': 'Place it with its rule (patterns bar; R rotates)',
                'instructions.lenia.a': 'Random soup in the center',
                'instructions.lenia.c': 'Clear the world',
                'notif.ca3d.rule': '3D rule: {rule}',
                'notif.ca3d.seeded': 'Volume seeded',
                'notif.ca3d.sizeError': 'The GPU does not support a {size}³ volume',
                'ca3d.error.format': 'use the S/B/C/N format, e.g. 4/4/5/M',
                'ca3d.error.pyramidFormat': 'use the B135/S02 format or a number from 0 to 4095',
                'ca3d.error.neighborhood': 'neighborhood must be M or VN',
                'ca3d.error.states': 'C must be an integer between 2 and 255',
                'ca3d.error.term': '"{term}" is not a number or range in {field}',
                'ca3d.error.descending': 'descending range {term} in {field}',
                'ca3d.error.range': '{value} exceeds the neighbor maximum ({max}) in {field}',
                'perf.upload': 'upload',
                'instructions.ca3d.title': '3D mode',
                'instructions.ca3d.key.drag': 'Drag',
                'instructions.ca3d.drag': 'Rotate the camera',
                'instructions.ca3d.key.pan': 'Right click or Shift + drag',
                'instructions.ca3d.pan': 'Pan',
                'instructions.ca3d.key.wheel': 'Wheel or pinch',
                'instructions.ca3d.wheel': 'Zoom in / out',
                'instructions.ca3d.key.dblclick': 'Double click',
                'instructions.ca3d.dblclick': 'Recenter the view (also with the button at the top)',
                'instructions.ca3d.g': 'Cell edges',
                'instructions.ca3d.a': 'Reseed',
                'wireworld.conductor': 'Conductor',
                'wireworld.head': 'Head',
                'wireworld.tail': 'Tail',
                'wireworld.neighborhood': 'Moore 8-neighbors, toroidal {wrap}',
                'wireworld.head_if': 'Head if 1-2 neighbors Head',
                'app.title.wireworld': 'Cellular Automaton — WireWorld',
                'notif.wireworld.enabled': 'WireWorld activated',
                'notif.wireworld.error': 'Error loading WireWorld engine',

                // Generations
                'generations.enable': 'Generations Mode (C>2)',
                'generations.states.label': 'States',
                'generations.states.hint': 'Generations',
                'app.title.generations': 'Cellular Automaton — Generations {rule}',
                'notif.generations.enabled': 'Generations activated: {rule}',
                'notif.generations.error': 'Error loading Generations engine',
                'langton.rule': 'Rule (L/R/N/U):',
                'langton.presets': 'Presets:',
                'langton.antCount': 'Ants:',
                'langton.header.colors': 'Colors',
                'langton.neighborhood': 'Langton: toroidal agent {wrap}',
                'langton.custom': 'custom',
                'langton.preset': 'preset',
                'app.title.langton': 'Cellular Automaton - Langton "{rule}"',
                'notif.langton.enabled': "Langton's Ant activated",
                'notif.langton.error': "Error loading Langton engine",
                'notif.wolfram.enabled': 'Wolfram Mode: Rule {rule}',
                'notif.rd2d.enabled': 'RD-2D Mode: 16 states active',
                'notif.standard.enabled': 'Standard 2D mode',
                'notif.pattern.exported': 'Pattern exported successfully',
                'notif.pattern.importedMCLPartial': 'MCL {game} pattern imported as binary (state > 0 = alive)',
                'notif.pattern.importedWireworld': '{width}×{height} WireWorld circuit imported',
                'notif.pattern.tooLarge': 'The pattern is {width}×{height}; the grid allows up to {max}×{max}',
                'notif.pattern.empty': 'No pattern to export',
                'notif.pattern.imported': 'Pattern imported successfully',
                'notif.pattern.invalidFormat': 'Unrecognized file format (.rle, .mc, .mcl or .json)',
                'notif.pattern.importError': 'Error importing pattern',
                'notif.rd2d.error': 'Engine RD-2D loading error',
                'notif.wolfram.error': 'Engine Wolfram loading error',
                'notif.automata.error': 'Error: Automaton not ready',
                'notif.rule.enabled': 'Rule {rule} enabled',
                'notif.rule.error': 'Rule error: {message}',
                'notif.pattern.importedWithRule': 'Pattern imported with rule {rule}',
                'notif.pattern.ruleUnsupported': 'Pattern imported; rule {rule} is not supported, keeping the current one',
                'notif.pattern.ruleNotApplied': 'Pattern imported; rule {rule} does not apply in this mode',
                'rule.import.unsupported': 'Unsupported rule: {rule}',
                'notif.rule.countsDropped': 'The neighborhood has {max} neighbors: removed counts {values} from the B/S fields',
                'notif.rule.pasted': 'Rule pasted: {rule}',
                'notif.rule.pasteUnsupported': 'Pasted rule {rule} is not supported, keeping the current one',
                'notif.rule.pasteNotApplied': 'Pasted rule {rule} does not apply in this mode',

                // Footer
                'footer.github': 'Code on GitHub',
                'footer.benchmark': '',

                // Botones móviles
                'mobile.close': 'Close',
                'mobile.menu': 'Menu',

                // Instalación de la app
                'install.button': 'Install app',
                'install.ios': 'In the browser, tap Share and then “Add to Home Screen”.',

                // Diálogos
                'confirm.resize': 'Changing the size will stop the simulation. Continue?',

                // Welcome modal
                'welcome.title': 'Welcome to Cellular Automaton',
                'welcome.subtitle': 'An interactive simulator of cellular automata rules running in real time.',
                'welcome.section.header.title': 'Top bar — Rules & Tools',
                'welcome.section.header.text': 'Shows the active rule, neighborhood info and grid visibility options. Below it, the mode row picks the automaton type: Life-like 2D, the special ones (Wolfram, Hexagonal, Langton, WireWorld…) or 3D.',
                'welcome.section.panel.title': 'Left panel — Settings',
                'welcome.section.panel.text': 'Options of the chosen mode (rules, or each special mode\'s own panel), neighborhood, speed, grid size, zoom, effects and palettes.',
                'welcome.section.patterns.title': 'Bottom bar — Patterns & Controls',
                'welcome.section.patterns.text': 'A library of predefined patterns, play/pause/step controls, speed buttons, and quick buttons to import/export patterns.',
                'welcome.section.quickstart.title': 'Quick start',
                'welcome.section.quickstart.text': 'Draw on the grid with your mouse, or press <kbd>A</kbd> to fill it randomly, then hit <kbd>Space</kbd> to watch it evolve.',
                'welcome.dontshow': "Don't show again",
                'welcome.close': 'Start',
            }
        };
    }

    /**
     * Cambia el idioma actual
     * @param {string} locale - Código de idioma ('es', 'en')
     * @param {boolean} updateDOM - Si debe actualizar el DOM (default: true)
     */
    setLocale(locale, updateDOM = true) {
        if (!this.translations[locale]) {
            console.warn(`🌐 Locale '${locale}' no disponible, usando fallback`);
            locale = this.fallbackLocale;
        }

        const previousLocale = this.currentLocale;
        this.currentLocale = locale;
        localStorage.setItem('automaton-locale', locale);

        // Actualizar selector si existe
        const languageSelect = document.getElementById('languageSelect');
        if (languageSelect) {
            languageSelect.value = locale;
        }
        this._syncLanguageButtons();

        // Notificar a observadores solo si cambió
        if (previousLocale !== locale) {
            this._notifyObservers();

            // Actualizar DOM si está inicializado
            if (updateDOM && this._initialized) {
                this.updateDOM();
            }
        }

        return this;
    }

    /**
     * Obtiene el idioma actual
     * @returns {string}
     */
    getLocale() {
        return this.currentLocale;
    }

    /**
     * Lista de idiomas disponibles
     * @returns {Array<{code: string, name: string}>}
     */
    getAvailableLocales() {
        return [
            {code: 'es', name: 'Español'},
            {code: 'en', name: 'English'}
        ];
    }

    /**
     * Traduce una clave con interpolación de variables
     * @param {string} key - Clave de traducción
     * @param {Object} vars - Variables para interpolación {varName: value}
     * @returns {string}
     */
    t(key, vars = {}) {
        const translation = this._getTranslation(key);
        return this._interpolate(translation, vars);
    }

    /**
     * Obtiene la traducción raw (sin interpolar)
     * @private
     */
    _getTranslation(key) {
        const localeData = this.translations[this.currentLocale];
        const fallbackData = this.translations[this.fallbackLocale];

        if (localeData?.[key] !== undefined) {
            return localeData[key];
        }

        if (fallbackData?.[key] !== undefined) {
            console.warn(`🌐 Key '${key}' no encontrada en '${this.currentLocale}', usando fallback`);
            return fallbackData[key];
        }

        console.warn(`🌐 Key '${key}' no encontrada en ningún locale`);
        return key; // Devolver la clave como fallback último
    }

    /**
     * Interpola variables en el string de traducción
     * @private
     */
    _interpolate(str, vars) {
        return str.replace(/\{(\w+)\}/g, (match, varName) => {
            return vars[varName] !== undefined ? vars[varName] : match;
        });
    }

    /**
     * Registra un observador para cambios de idioma
     * @param {Function} callback - Función a llamar cuando cambie el idioma
     * @returns {Function} - Función para desregistrar
     */
    onLocaleChange(callback) {
        this.observers.add(callback);
        return () => this.observers.delete(callback);
    }

    /**
     * Notifica a todos los observadores
     * @private
     */
    _notifyObservers() {
        this.observers.forEach(cb => {
            try {
                cb(this.currentLocale);
            } catch (e) {
                console.error('Error en observer de i18n:', e);
            }
        });
    }

    /**
     * Actualiza todos los elementos DOM con atributo data-i18n
     * SOLO elementos estáticos, NO elementos dinámicos
     */
    updateDOM() {
        document.querySelectorAll('[data-i18n]').forEach(el => {
            const key = el.getAttribute('data-i18n');
            const varsAttr = el.getAttribute('data-i18n-vars');
            let vars = {};

            if (varsAttr && varsAttr.trim() !== '') {
                try {
                    vars = JSON.parse(varsAttr);
                } catch (e) {
                    console.warn('Error parseando data-i18n-vars:', e);
                    vars = {};
                }
            }

            const translation = this.t(key, vars);

            if (el.hasAttribute('data-i18n-attr')) {
                const attr = el.getAttribute('data-i18n-attr');
                el.setAttribute(attr, translation);
            } else if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
                el.placeholder = translation;
            } else {
                el.textContent = translation;
            }
        });

        // Actualizar título del documento (sin variables)
        document.title = this.t('app.title');
    }
}

export const i18n = new I18n();

/** Helper de acceso rápido a traducciones — equivalente al anterior window.t */
export const t = (key, vars) => i18n.t(key, vars);