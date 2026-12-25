/**
 * Formateador de IntelliJ IDEA (idea64.exe format) sobre los archivos modificados o nuevos.
 *
 *   node .claude/hooks/formatear.mjs
 *
 * Lo corre también check-commit.mjs antes de cada commit de Claude. Formatea una copia temporal y
 * trae de vuelta solo lo que cambió. Usa el estilo por defecto de IDEA, que es el del proyecto.
 */
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buscarIdea, entornoAislado} from './idea.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TOPE_MS = 100_000;

/** Los JSON de assets/ son datos compactos: formateado, patterns.json suma unas 11.000 líneas. */
const seFormatea = (f) => /\.(m?js|css|html|json|md|yml)$/.test(f) && !/^assets\/.*\.json$/.test(f);

/** Archivos modificados respecto de HEAD, en el índice o no, más los nuevos que git no ignora. */
export function cambiados() {
    const listar = (...args) => (spawnSync('git', ['-C', ROOT, ...args], {encoding: 'utf8'}).stdout ?? '').split('\0').filter(Boolean);
    return [...new Set([
        ...listar('diff', '-z', '--name-only', '--diff-filter=d', 'HEAD'),
        ...listar('ls-files', '-z', '--others', '--exclude-standard'),
    ])].filter(f => existsSync(join(ROOT, f)));
}

/** Formatea esas rutas (relativas a la raíz) y devuelve las que cambiaron. */
export function formatear(archivos) {
    const rutas = archivos.filter(seFormatea);
    if (!rutas.length) return [];
    const idea = buscarIdea();
    const base = mkdtempSync(join(tmpdir(), 'formatear-'));
    try {
        const copia = join(base, 'copia');
        const originales = new Map();
        for (const ruta of rutas) {
            mkdirSync(dirname(join(copia, ruta)), {recursive: true});
            cpSync(join(ROOT, ruta), join(copia, ruta));
            originales.set(ruta, readFileSync(join(copia, ruta)));
        }
        // Se pasa la carpeta y no cada archivo: Windows limita el largo del comando
        const r = spawnSync(idea, ['format', '-allowDefaults', '-r', copia],
            {env: entornoAislado(base), encoding: 'utf8', timeout: TOPE_MS});
        const hechos = Number(/(\d+) file\(s\) formatted/.exec(r.stdout ?? '')?.[1] ?? 0);
        if (r.error || r.status !== 0 || hechos !== rutas.length) {
            throw new Error(`IDEA formateó ${hechos} de ${rutas.length} archivos (salida ${r.status})`
                + `\n${r.error?.message ?? ((r.stdout ?? '') + (r.stderr ?? '')).slice(-1500)}`);
        }
        return rutas.filter(ruta => {
            const nuevo = readFileSync(join(copia, ruta));
            if (nuevo.equals(originales.get(ruta))) return false;
            // Si alguien lo editó mientras tanto, no pisar esa edición
            if (!readFileSync(join(ROOT, ruta)).equals(originales.get(ruta))) {
                throw new Error(`${ruta} cambió durante el formateo; volver a correrlo`);
            }
            writeFileSync(join(ROOT, ruta), nuevo);
            return true;
        });
    } finally {
        try {
            rmSync(base, {recursive: true, force: true, maxRetries: 10, retryDelay: 300});
        } catch {
            // Queda en la carpeta temporal
        }
    }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    try {
        const tocados = formatear(cambiados());
        console.log(tocados.length ? `Formateados:\n- ${tocados.join('\n- ')}` : 'Nada que formatear');
    } catch (error) {
        console.error(`No se pudo formatear: ${error.message}`);
        process.exitCode = 1;
    }
}
