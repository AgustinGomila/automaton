/**
 * Hook PreToolUse (Bash|PowerShell): revisa el repo antes de un `git commit` de Claude.
 *
 * El hook de edición solo ve Edit y Write; los cambios hechos con scripts pasan de largo.
 * Mira todo lo modificado o nuevo, no solo lo que está en el índice, porque el `git add`
 * suele venir en el mismo comando que el commit.
 *
 *   - sintaxis de los .js cambiados
 *   - ningún package.json ni node_modules en el repo
 *   - claves i18n en los dos idiomas, y las de index.html, definidas
 *   - archivos nuevos presentes en el árbol de los dos README
 *   - lista de archivos de sw.js al día con lo que carga la app
 *   - mensaje con prefijo del proyecto y sin Co-Authored-By
 *   - formato de IntelliJ IDEA (formatear.mjs), al final y solo si lo demás está bien. Si cambia
 *     algún archivo el commit también se frena: hay que revisar el diff y volver a agregarlo
 *
 * Exit 2 + stderr: el commit no se hace y Claude recibe la lista. Un fallo del propio hook
 * no bloquea.
 */
import {existsSync, readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {basename, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {cambiados, formatear} from './formatear.mjs';
import {syntaxError} from './sintaxis.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PREFIXES = ['Perf', 'Fix', 'Feat', 'Docs', 'Cleanup', 'Chore'];

const git = (...args) => spawnSync('git', ['-C', ROOT, ...args], {encoding: 'utf8'}).stdout ?? '';
const read = (path) => readFileSync(resolve(ROOT, path), 'utf8');

/** `git [opciones] commit` al principio de un comando, no la palabra dentro de un texto. */
export function commitStart(command) {
    const m = /(?:^|[;&|\n(])[ \t]*git(?:[ \t]+(?:-[cC][ \t]+(?:"[^"]*"|'[^']*'|\S+)|--?[\w-]+(?:=\S+)?))*[ \t]+commit(?![\w-])/.exec(command);
    return m ? m.index : -1;
}

/** Asunto del commit: heredoc, here-string, -m o -F archivo. null si no se puede saber. */
export function commitSubject(command) {
    const rest = command.slice(commitStart(command));
    const heredoc = /<<-?\s*(['"]?)(\w+)\1[^\n]*\n([\s\S]*?)\n\s*\2\b/.exec(rest);
    const hereString = /@(['"])\r?\n([\s\S]*?)\r?\n\1@/.exec(rest);
    let text = heredoc?.[3] ?? hereString?.[2];
    if (text === undefined) {
        const m = /\s(?:-[a-z]*m|--message)(?:\s+|=)(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/.exec(rest);
        text = m?.[1] ?? m?.[2];
    }
    if (text === undefined) {
        const file = /\s(?:-F|--file)(?:\s+|=)["']?([^\s"']+)/.exec(rest)?.[1];
        if (file && file !== '-' && existsSync(resolve(ROOT, file))) text = read(file);
    }
    return text?.trim().split('\n')[0].trim() || null;
}

function checkI18n() {
    const source = read('scripts/ui/i18n.js');
    const count = new Map();
    for (const [, , key] of source.matchAll(/^\s+(['"])([\w.\-]+)\1:/gm)) count.set(key, (count.get(key) ?? 0) + 1);
    const out = [];
    const unpaired = [...count].filter(([, n]) => n !== 2).map(([key]) => key);
    if (unpaired.length) out.push(`i18n.js: claves que no están una vez por idioma: ${unpaired.join(', ')}`);
    const used = new Set([...read('index.html').matchAll(/data-i18n="([^"]+)"/g)].map(m => m[1]));
    const missing = [...used].filter(key => !count.has(key));
    if (missing.length) out.push(`index.html usa claves i18n sin definir: ${missing.join(', ')}`);
    return out;
}

function checkReadmes(files) {
    const listed = files.filter(f => /^(scripts|assets|styles)\//.test(f));
    return ['README.md', 'README_en.md'].flatMap(readme => {
        const text = read(readme);
        const missing = listed.filter(f => !text.includes(basename(f)));
        return missing.length ? [`${readme}: faltan en el árbol de archivos: ${missing.join(', ')}`] : [];
    });
}

/** Un archivo que falte en la lista rompe la app sin conexión; uno que sobre, la copia entera. */
function checkOffline(files) {
    const block = /const FILES = \[([\s\S]*?)\];/.exec(read('sw.js'))?.[1] ?? '';
    const listed = new Set([...block.matchAll(/'([^']+)'/g)].map(m => m[1]));
    const missing = files.filter(f => /^(scripts|assets|styles)\/.*\.(js|css|json)$/.test(f) && !listed.has(f));
    const stale = [...listed].filter(f => !existsSync(resolve(ROOT, f)));
    return [
        ...missing.length ? [`sw.js: faltan en FILES: ${missing.join(', ')}`] : [],
        ...stale.length ? [`sw.js: FILES nombra archivos que no existen: ${stale.join(', ')}`] : [],
    ];
}

function review(command, changed) {
    const list = (...args) => git(...args).split('\0').filter(Boolean);
    const untracked = list('ls-files', '-z', '--others', '--exclude-standard');
    const all = [...new Set([...list('ls-files', '-z'), ...untracked])].filter(f => existsSync(resolve(ROOT, f)));

    const problems = changed.filter(f => /\.js$/.test(f)).map(f => syntaxError(resolve(ROOT, f))).filter(Boolean);
    const npm = all.filter(f => /(^|\/)(package(-lock)?\.json$|node_modules\/)/.test(f));
    if (npm.length) problems.push(`El repo no lleva package.json ni dependencias: ${npm.slice(0, 5).join(', ')}`);
    problems.push(...checkI18n(), ...checkReadmes(all), ...checkOffline(all));

    if (/co-authored-by/i.test(command.slice(commitStart(command)))) problems.push('El mensaje lleva Co-Authored-By: en este proyecto va sin esa línea');
    const subject = commitSubject(command);
    if (subject && !new RegExp(`^(${PREFIXES.join('|')}): \\S`).test(subject)) {
        problems.push(`El asunto "${subject}" no empieza con un prefijo del proyecto (${PREFIXES.map(p => p + ':').join(', ')})`);
    }
    return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    let command;
    try {
        command = JSON.parse(readFileSync(0, 'utf8')).tool_input?.command ?? '';
    } catch {
        process.exit(0);
    }
    if (commitStart(command) < 0) process.exit(0);

    let problems;
    try {
        const changed = cambiados();
        problems = review(command, changed);
        if (!problems.length) {
            const formatted = formatear(changed);
            if (formatted.length) {
                problems.push('IntelliJ IDEA reformateó estos archivos; revisar el diff, volver a hacerles '
                    + `git add y repetir el commit: ${formatted.join(', ')}`);
            }
        }
    } catch (error) {
        process.stderr.write(`check-commit.mjs no pudo revisar: ${error.message}\n`);
        process.exit(1);   // avisa sin bloquear
    }
    if (problems.length) {
        process.stderr.write(`Commit frenado por la revisión del proyecto:\n- ${problems.join('\n- ')}\n`);
        process.exit(2);
    }
}
