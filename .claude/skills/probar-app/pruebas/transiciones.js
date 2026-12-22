/** Cambios entre modos con geometría o renderer propios: lienzos, worker y tamaño del grid. */
export default async (p) => {
    const salida = {};
    const pares = ['hexagonal', 'langton', 'triangle', 'wireworld', 'hexagonal', 'rd2d', 'triangle', 'wolfram', 'lenia', 'ulam-warburton',
        'ca3d', 'triangle', 'lenia', 'hexagonal', 'ca3d', 'standard'];
    let antes = 'inicio';
    for (const modo of pares) {
        await p.modo(modo);
        const {a} = p;
        salida[`${antes} → ${modo}`] = [`${a.gridWidth}x${a.gridHeight}`, `celda ${a.cellSize}`, a.renderer.constructor.name,
            `lienzos ${document.querySelectorAll('#canvas ~ canvas').length}`, `worker ${!!a.worker}`,
            `3d ${document.body.classList.contains('mode-3d')}`].join(', ');
        antes = modo;
    }
    return salida;
};
