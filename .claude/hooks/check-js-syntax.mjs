/**
 * Hook PostToolUse (Edit|Write|MultiEdit): chequea la sintaxis del .js editado.
 *
 * El proyecto no tiene build ni linter: un error de sintaxis recién aparece al cargar la
 * página. Exit 2 + stderr: el error vuelve a Claude para que lo corrija.
 */
import {readFileSync} from 'node:fs';
import {syntaxError} from './sintaxis.mjs';

let input;
try {
    input = JSON.parse(readFileSync(0, 'utf8'));
} catch {
    process.exit(0);
}

const file = input.tool_input?.file_path ?? input.tool_response?.filePath;
if (!file || !/\.js$/i.test(file)) process.exit(0);

const error = syntaxError(file);
if (error) {
    process.stderr.write(error + '\n');
    process.exit(2);
}
