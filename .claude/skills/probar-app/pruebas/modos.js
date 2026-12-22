/** Todos los modos en ronda: siembra, 10 pasos, contenido y dibujo; después, la vuelta a Life-like. */
export default async (p) => {
    const salida = {};
    for (const modo of ['standard', 'hexagonal', 'triangle', 'wolfram', 'ulam-warburton', 'langton', 'wireworld', 'rd2d', 'lenia', 'ca3d']) {
        await p.modo(modo);
        p.sembrar();
        p.a.randomize(0.3);
        await p.pasos(10);
        salida[modo] = {...p.estado(), dibujo: p.dibujo(), titulo: document.title, vecindad: p.$('neighborhoodInfo').textContent.trim()};
    }
    await p.modo('standard');
    p.sembrar();
    p.a.randomize(0.3);
    await p.pasos(10);
    salida.vuelta = {...p.estado(), dibujo: p.dibujo()};
    return salida;
};
