/**
 * inspeccionar.mjs — Inspección de código de IntelliJ IDEA por línea de comandos, sin dependencias.
 *
 *   node .claude/skills/inspeccionar/inspeccionar.mjs [opciones]
 *
 * Corre sobre una copia del proyecto en la carpeta temporal y con configuración propia: no toca
 * el repo ni la sesión de IDEA que esté abierta. Descarta lo que en este proyecto es ruido.
 *
 * --contra REV  inspecciona también esa revisión de git y muestra solo los avisos nuevos, de todos los tipos
 * --todo        sin filtrar
 *
 * Sale con 1 si la inspección no pudo correr; que haya avisos no es un error. IDEA se busca en
 * las rutas habituales de Windows o en IDEA_PATH (ruta de idea64.exe).
 */
import {execFile, spawn} from 'node:child_process';
import {
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs, promisify} from 'node:util';

const AQUI = fileURLToPath(new URL('.', import.meta.url));
const RAIZ = resolve(AQUI, '../../..');
const ejecutar = promisify(execFile);
const git = async (...args) => (await ejecutar('git', ['-C', RAIZ, ...args], {maxBuffer: 1 << 28})).stdout;

const TOPE_MS = 9 * 60_000;
const PASADAS = 3;

/** Tipos que acá son casi siempre límites de la inferencia de IDEA: solo se cuentan. */
const RUIDO = new Set([
    'JSUnresolvedReference', 'JSCheckFunctionSignatures', 'JSValidateTypes', 'JSSuspiciousNameCombination',
    'JSCommentMatchesSignature', 'JSBitwiseOperatorUsage', 'JSJQueryEfficiency', 'JSNonASCIINames',
    'JSUnresolvedLibraryURL', 'CssNoGenericFontName', 'CssInvalidHtmlTagReference', 'CssInvalidPseudoSelector',
    'CssInvalidPropertyValue', 'CssNonIntegerLengthInPixels', 'UndefinedParamsPresent', 'MarkdownIncorrectTableFormatting',
    'DuplicatedCode'
]);

function buscarIdea() {
    if (process.env.IDEA_PATH) {
        if (!existsSync(process.env.IDEA_PATH)) throw new Error(`IDEA_PATH no existe: ${process.env.IDEA_PATH}`);
        return process.env.IDEA_PATH;
    }
    const {LOCALAPPDATA = '', ProgramFiles = ''} = process.env;
    const carpetas = [join(LOCALAPPDATA, 'Programs'), join(ProgramFiles, 'JetBrains'), join(LOCALAPPDATA, 'JetBrains/Toolbox/apps')];
    const encontrados = carpetas.filter(c => existsSync(c))
        .flatMap(c => readdirSync(c).map(n => join(c, n, 'bin', 'idea64.exe')))
        .filter(r => existsSync(r))
        .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    if (!encontrados.length) throw new Error('No se encontró IntelliJ IDEA; indicar idea64.exe en IDEA_PATH');
    return encontrados[0];
}

/** Archivos de la copia de trabajo: los versionados y los nuevos que git no ignora. */
async function copiarTrabajo(destino) {
    const lista = (await git('ls-files', '-coz', '--exclude-standard')).split('\0');
    for (const ruta of new Set(lista)) {
        if (!ruta || !existsSync(join(RAIZ, ruta))) continue;
        mkdirSync(dirname(join(destino, ruta)), {recursive: true});
        cpSync(join(RAIZ, ruta), join(destino, ruta));
    }
}

async function copiarRevision(rev, destino) {
    await git('archive', '--format=tar', '-o', join(destino, 'rev.tar'), rev);
    // Ruta relativa: el tar de Git Bash toma "C:" por el nombre de otra máquina
    await ejecutar('tar', ['-xf', 'rev.tar'], {cwd: destino});
    rmSync(join(destino, 'rev.tar'));
}

const listar = (p) => readdirSync(p, {recursive: true}).map(r => r.replaceAll('\\', '/')).filter(r => statSync(join(p, r)).isFile());

/** Una pasada de IDEA: sus avisos y los archivos que dice haber analizado. */
async function pasada(idea, proyecto, salida, propiedades) {
    mkdirSync(salida);
    const args = ['inspect', proyecto, join(AQUI, 'perfil.xml'), salida, '-v2', '-format', 'json'];
    const texto = await new Promise((bien, mal) => {
        const proceso = spawn(idea, args, {
            env: {...process.env, IDEA_PROPERTIES: propiedades},
            stdio: ['ignore', 'pipe', 'pipe']
        });
        let salidaTexto = '', errores = '';
        proceso.stdout.setEncoding('utf8').on('data', d => salidaTexto += d);
        proceso.stderr.setEncoding('utf8').on('data', d => errores += d);
        const tope = setTimeout(() => proceso.kill(), TOPE_MS);
        proceso.on('error', mal);
        proceso.on('close', codigo => {
            clearTimeout(tope);
            if (codigo === 0) bien(salidaTexto);
            else mal(new Error(`IDEA terminó con ${codigo ?? 'el tope de tiempo'}\n${(salidaTexto + errores).slice(-2000)}`));
        });
    });
    // "Analyzing code in …\scripts\main.js"
    const analizados = new Set([...texto.matchAll(/Analyzing code in [^\\/]*[\\/](.+?)\r?$/gm)].map(m => m[1].replaceAll('\\', '/')));
    // Sin esto, un proyecto que IDEA no llegó a abrir se vería como "sin avisos"
    if (!analizados.has('scripts/main.js') && analizados.size < 10) throw new Error(`IDEA no analizó el proyecto\n${texto.slice(-2000)}`);

    const avisos = [];
    for (const archivo of readdirSync(salida)) {
        if (!archivo.endsWith('.json') || archivo.startsWith('.') || archivo.endsWith('_aggregate.json')) continue;
        for (const p of JSON.parse(readFileSync(join(salida, archivo), 'utf8')).problems ?? []) {
            avisos.push({
                tipo: archivo.slice(0, -5),
                archivo: p.file.replace('file://$PROJECT_DIR$/', ''),
                linea: p.line,
                elemento: p.highlighted_element ?? '',
                texto: p.description.replace(/<[^>]+>/g, '').replace(/&#32;|&nbsp;/g, ' ')
                    .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replace(/\s+/g, ' ').trim()
            });
        }
    }
    return {avisos, analizados};
}

/**
 * Inspecciona una copia. IDEA se saltea a veces algún archivo sin avisar (se midieron de 1 a 3 de
 * unos 110, distintos cada vez): si falta alguno se repite la pasada, con el índice ya hecho, y se
 * toman de ahí solo los avisos de esos archivos.
 */
async function inspeccionar(idea, base, copiar) {
    const proyecto = join(base, 'proyecto');
    mkdirSync(proyecto, {recursive: true});
    await copiar(proyecto);
    const archivos = listar(proyecto);
    if (existsSync(join(RAIZ, '.idea'))) cpSync(join(RAIZ, '.idea'), join(proyecto, '.idea'), {recursive: true});

    const propiedades = join(base, 'idea.properties');
    writeFileSync(propiedades, ['config', 'system', 'plugins', 'log']
        .map(n => `idea.${n}.path=${join(base, n).replaceAll('\\', '/')}`).join('\n'));

    const avisos = [];
    let faltan = new Set(archivos.filter(a => /\.(m?js|css|html)$/.test(a)));
    for (let vez = 1; vez <= PASADAS && faltan.size; vez++) {
        const p = await pasada(idea, proyecto, join(base, `resultados${vez}`), propiedades);
        avisos.push(...p.avisos.filter(a => vez === 1 ? !faltan.has(a.archivo) || p.analizados.has(a.archivo)
            : faltan.has(a.archivo) && p.analizados.has(a.archivo)));
        faltan = new Set([...faltan].filter(a => !p.analizados.has(a)));
    }
    return {proyecto, archivos, avisos, faltan};
}

/** IDEA no ve los nombres que se arman o se leen desde otro lado: se confirman contando menciones. */
function crearConfirmacion(proyecto, archivos) {
    const menciones = new Map(), fueraDeCss = new Set();
    for (const ruta of archivos.filter(a => /^((scripts|\.claude)\/.*\.m?js|(index|benchmark)\.html)$/.test(a))) {
        const texto = readFileSync(join(proyecto, ruta), 'utf8');
        for (const nombre of texto.match(/[\w$]+/g) ?? []) menciones.set(nombre, (menciones.get(nombre) ?? 0) + 1);
        for (const nombre of texto.match(/[\w-]+/g) ?? []) fueraDeCss.add(nombre);
    }
    return ({tipo, elemento, archivo}) => {
        if (tipo === 'JSUnusedGlobalSymbols') return menciones.get(elemento) === 1;
        if (tipo === 'CssUnusedSymbol') return archivo.endsWith('.css') && !fueraDeCss.has(elemento.replace(/^[.#]/, ''));
        return true;
    };
}

/** Variables CSS sin definir en lo que carga la app. IDEA da por buenas las que solo define benchmark.html. */
function variablesSinDefinir(proyecto, archivos) {
    const textos = archivos.filter(a => a === 'index.html' || /^(styles|scripts)\/.*\.(css|js)$/.test(a))
        .map(a => [a, readFileSync(join(proyecto, a), 'utf8')]);
    const definidas = new Set(textos.flatMap(([, t]) =>
        [...t.matchAll(/(--[\w-]+)\s*:|setProperty\(['"`](--[\w-]+)/g)].map(m => m[1] ?? m[2])));
    return textos.flatMap(([archivo, t]) => t.split('\n').flatMap((linea, i) =>
        [...linea.matchAll(/var\((--[\w-]+)\s*\)/g)].filter(m => !definidas.has(m[1])).map(m => ({
            tipo: 'VariableCssSinDefinir',
            archivo,
            linea: i + 1,
            elemento: m[1],
            texto: `${m[1]} no está definida en la app`
        }))));
}

/** Sin la línea ni los números de "lines 10-20", que cambian al editar más arriba. */
const clave = (a) => [a.tipo, a.archivo, a.elemento, a.texto.replace(/[\d,]+/g, '#')].join('|');

function soloNuevos(avisos, base) {
    const quedan = new Map();
    for (const a of base) quedan.set(clave(a), (quedan.get(clave(a)) ?? 0) + 1);
    return avisos.filter(a => {
        const n = quedan.get(clave(a)) ?? 0;
        if (n) quedan.set(clave(a), n - 1);
        return n === 0;
    });
}

function mostrar(avisos) {
    for (const [tipo, lista] of Object.entries(Object.groupBy(avisos, a => a.tipo)).sort()) {
        console.log(`\n${tipo} (${lista.length})`);
        for (const a of lista.sort((x, y) => x.archivo.localeCompare(y.archivo) || x.linea - y.linea)) {
            console.log(`  ${a.archivo}:${a.linea}  ${a.texto.slice(0, 160)}`);
        }
    }
}

const {values: opciones} = parseArgs({options: {contra: {type: 'string'}, todo: {type: 'boolean', default: false}}});
const carpeta = mkdtempSync(join(tmpdir(), 'inspeccionar-'));
try {
    const idea = buscarIdea();
    if (opciones.contra) await git('rev-parse', '--verify', `${opciones.contra}^{commit}`);
    const correr = async (nombre, copiar) => {
        const {proyecto, archivos, avisos, faltan} = await inspeccionar(idea, join(carpeta, nombre), copiar);
        return {
            faltan,
            avisos: [...avisos, ...variablesSinDefinir(proyecto, archivos)],
            confirmado: crearConfirmacion(proyecto, archivos)
        };
    };
    const pendientes = [correr('trabajo', copiarTrabajo)];
    if (opciones.contra) pendientes.push(correr('base', d => copiarRevision(opciones.contra, d)));
    // allSettled: ninguna instancia puede seguir escribiendo cuando se borra la carpeta
    const corridas = await Promise.allSettled(pendientes);
    const fallo = corridas.find(c => c.status === 'rejected');
    if (fallo) throw fallo.reason;
    const [actual, base] = corridas.map(c => c.value);

    // Un archivo sin analizar en la base haría pasar por nuevos todos sus avisos
    const candidatos = base ? soloNuevos(actual.avisos, base.avisos).filter(a => !base.faltan.has(a.archivo)) : actual.avisos;
    const visibles = opciones.todo ? candidatos
        : candidatos.filter(a => actual.confirmado(a) && (base || !RUIDO.has(a.tipo)));
    mostrar(visibles);
    console.log(`\n${visibles.length} avisos${base ? ` nuevos respecto de ${opciones.contra}` : ''}; `
        + `${candidatos.length - visibles.length} descartados como ruido (--todo los muestra)`);
    const faltan = new Set([...actual.faltan, ...base?.faltan ?? []]);
    if (faltan.size) console.log(`SIN REVISAR, IDEA no los analizó en ${PASADAS} pasadas: ${[...faltan].join(', ')}`);
} catch (error) {
    console.error(`No se pudo inspeccionar: ${error.message}`);
    process.exitCode = 1;
} finally {
    rmSync(carpeta, {recursive: true, force: true, maxRetries: 10, retryDelay: 300});
}
