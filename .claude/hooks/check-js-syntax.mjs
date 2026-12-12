/**
 * Hook PostToolUse (Edit|Write|MultiEdit): chequea la sintaxis del .js editado.
 *
 * El proyecto no tiene build ni linter: un error de sintaxis recién aparece al
 * cargar la página. Los módulos ESM se chequean con --input-type=module (sin
 * package.json, `node --check` los trataría como CommonJS); los workers
 * (*-worker.js) son scripts clásicos y se chequean como tales.
 *
 * Exit 2 + stderr: el error vuelve a Claude para que lo corrija.
 */
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

let input;
try {
    input = JSON.parse(readFileSync(0, 'utf8'));
} catch {
    process.exit(0);
}

const file = input.tool_input?.file_path ?? input.tool_response?.filePath;
if (!file || !/\.js$/i.test(file)) process.exit(0);

let source;
try {
    source = readFileSync(file, 'utf8');
} catch {
    process.exit(0);   // borrado o movido: nada que chequear
}

const isWorker = /-worker\.js$/i.test(file);
const result = isWorker
    ? spawnSync(process.execPath, ['--check', file], {encoding: 'utf8'})
    : spawnSync(process.execPath, ['--input-type=module', '--check'], {input: source, encoding: 'utf8'});

if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').replaceAll('[stdin]', file).trim();
    process.stderr.write(`Error de sintaxis (${isWorker ? 'worker, script clásico' : 'módulo ESM'}) en ${file}:\n${detail}\n`);
    process.exit(2);
}
