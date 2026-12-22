/** Lenia 3D: panel, pasos en el worker, vistas, siembra, reglas inválidas y tamaño. */
export default async (p) => {
    const {a, $} = p;
    const salida = {};
    // Como quien abre Lenia y pasa el espacio a 3D
    await p.modo('lenia');
    p.cambiar('leniaDims', '3');
    const e = () => a.lenia3dEngine;
    await p.hasta(() => a.specialMode === 'lenia3d' && e()?.state);
    const estado = () => ({n: e().n, R: e().params.R, generacion: a.generation, masa: e().getPopulation(), estado: p.huella(e().state)});
    // El estado viaja al worker y vuelve: se espera a que deje de cambiar
    const quieto = async () => {
        for (let igual = 0, antes; igual < 6;) {
            await p.esperar(50);
            const ahora = `${e().stateSize} ${a.generation} ${e().mass}`;
            igual = ahora === antes ? igual + 1 : 0;
            antes = ahora;
        }
    };
    await quieto();
    salida.inicio = {...estado(), titulo: document.title, vecindad: $('neighborhoodInfo').textContent.trim(), vista: $('lenia3dView').value,
        tamanos: [...$('lenia3dSize').options].map(o => o.text).join(' | '), especies: $('lenia3dSpecies').options.length,
        paneles: `2D ${p.visible('leniaControls')}, 3D ${p.visible('lenia3dControls')}`};
    await p.pasos(20);
    await quieto();
    salida.pasos = {...estado(), niebla: p.dibujo()};
    p.cambiar('lenia3dView', '0');
    salida.superficie = p.dibujo();
    p.cambiar('lenia3dCut', '60');
    salida.corte = p.dibujo();

    p.sembrar();
    $('lenia3dSoupBtn').click();
    await quieto();
    salida.sopa = estado();
    $('clearBtn').click();
    await quieto();
    salida.limpio = estado();
    p.cambiar('lenia3dSpecies', '18');
    await quieto();
    salida.especie = {...estado(), dibujo: p.dibujo()};
    for (const regla of ['R=40;T=10;b=1;m=0.12;s=0.01', 'R=abc']) {
        p.cambiar('lenia3dRule', regla);
        $('applyLenia3DRuleBtn').click();
        await quieto();
        salida[`rechaza ${regla}`] = estado();
    }
    p.cambiar('lenia3dSize', '128');
    await p.hasta(() => e().stateSize === 128, 20_000);
    await quieto();
    salida.t128 = estado();
    p.cambiar('leniaDims', '2');
    await p.hasta(() => a.specialMode === 'lenia');
    await p.reposo();
    salida.a2d = `${a.renderer.constructor.name} ${a.gridWidth}x${a.gridHeight}`;
    return salida;
};
