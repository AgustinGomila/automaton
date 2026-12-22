/** Redimensionar el grid con cada motor multiestado: conserva lo que entra y sigue avanzando. */
export default async (p) => {
    const salida = {};
    for (const modo of ['generations', 'wireworld', 'langton', 'rd2d', 'ulam-warburton', 'wolfram']) {
        if (modo === 'generations') p.cambiar('generationsStates', '5');
        else await p.modo(modo);
        await p.hasta(() => p.a.specialMode === modo);
        await p.reposo();
        p.sembrar();
        p.a.randomize(0.3);
        await p.pasos(3);
        for (const [w, h] of [[300, 200], [150, 260], [400, 300]]) {
            p.a.resizeGrid(w, h);
            await p.pasos(1);
            salida[`${modo} ${w}x${h}`] = p.estado();
        }
        if (modo === 'generations') {
            p.cambiar('generationsStates', '2');
            await p.hasta(() => p.a.specialMode === null);
        }
    }
    return salida;
};
