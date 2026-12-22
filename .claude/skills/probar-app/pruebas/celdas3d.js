/** Modo 3D: las tres celdas, sus ejemplos, esquemas de color, volumen conservado y contexto WebGL perdido. */
export default async (p) => {
    const {a, $} = p;
    const salida = {};
    await p.modo('ca3d');
    const estado = () => {
        const e = a.ca3dEngine;
        return {celda: e.cell, regla: e.rule.text, n: e.sx, panel: $('ca3dSize').value, generacion: a.generation, poblacion: e.population,
            contenido: p.huella(e.state)};
    };
    p.cambiar('ca3dSize', '64');
    for (const celda of ['cube', 'pyramid', 'rhombic']) {
        p.cambiar('ca3dCell', celda);
        await p.hasta(() => a.ca3dEngine?.cell === celda);
        await p.reposo();
        // Los ejemplos no cambian el volumen
        for (const opcion of [...$('ca3dPreset').options].filter(o => /^\d+$/.test(o.value))) {
            p.sembrar();
            p.cambiar('ca3dPreset', opcion.value);
            await p.pasos(12);
            salida[`${celda} ${opcion.text.trim()}`] = {...estado(), dibujo: p.dibujo()};
        }
        for (const esquema of ['1', '2', '0']) {
            p.cambiar('ca3dScheme', esquema);
            salida[`${celda} color ${esquema}`] = p.dibujo();
        }
        p.cambiar('ca3dBorders', true);
        p.cambiar('ca3dCut', '40');
        salida[`${celda} bordes y corte`] = p.dibujo();
        p.cambiar('ca3dBorders', false);
        p.cambiar('ca3dCut', '100');
        p.sembrar();
        $('randomCA3DRuleBtn').click();
        salida[`${celda} regla al azar`] = estado();
    }
    p.cambiar('ca3dWrap', false);
    p.cambiar('ca3dPreset', '0');
    await p.pasos(12);
    salida.sinBordeToroidal = estado();

    const antes = p.dibujo();
    const contexto = a.renderer.gl.getExtension('WEBGL_lose_context');
    contexto.loseContext();
    await p.esperar(300);
    contexto.restoreContext();
    await p.hasta(() => !a.renderer.gl.isContextLost());
    await p.esperar(300);
    salida.contextoRecuperado = p.dibujo() === antes;
    return salida;
};
