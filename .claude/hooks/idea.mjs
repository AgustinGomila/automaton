/**
 * IntelliJ IDEA por línea de comandos, compartido por el formateo y la skill inspeccionar.
 */
import {existsSync, readdirSync, statSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

/** Ruta de idea64.exe: IDEA_PATH o la instalación más nueva de las rutas habituales de Windows. */
export function buscarIdea() {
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

/**
 * Entorno para correr IDEA con configuración propia dentro de `base`. Sin esto no arranca si el
 * usuario tiene el IDE abierto.
 */
export function entornoAislado(base) {
    const propiedades = join(base, 'idea.properties');
    writeFileSync(propiedades, ['config', 'system', 'plugins', 'log']
        .map(n => `idea.${n}.path=${join(base, n).replaceAll('\\', '/')}`).join('\n'));
    return {...process.env, IDEA_PROPERTIES: propiedades};
}
