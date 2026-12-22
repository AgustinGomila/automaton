/**
 * Chequeo de sintaxis de un .js del proyecto, compartido por los hooks. Los módulos ESM se
 * chequean con --input-type=module (sin package.json, `node --check` los trataría como
 * CommonJS); los workers (*-worker.js) por archivo, porque hay clásicos y de módulo.
 *
 * @param {string} file
 * @returns {string|null} el error, o null si está bien o el archivo ya no existe
 */
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

export function syntaxError(file) {
    let source;
    try {
        source = readFileSync(file, 'utf8');
    } catch {
        return null;
    }
    const isWorker = /-worker\.js$/i.test(file);
    const result = isWorker
        ? spawnSync(process.execPath, ['--check', file], {encoding: 'utf8'})
        : spawnSync(process.execPath, ['--input-type=module', '--check'], {input: source, encoding: 'utf8'});
    if (result.status === 0) return null;
    const detail = (result.stderr || result.stdout || '').replaceAll('[stdin]', file).trim();
    return `Error de sintaxis (${isWorker ? 'worker' : 'módulo ESM'}) en ${file}:\n${detail}`;
}
