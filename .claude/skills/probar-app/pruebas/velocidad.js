/** gen/s a velocidad máxima por modo (con --velocidad). Depende del equipo: no se compara, se muestra. */
export default async (p) => {
    const pedido = (modo) => !p.filtro.length || p.filtro.includes(modo);
    const medir = async (nombre, ms = 2500) => {
        p.a.setSpeed(10);
        p.a.start();
        await p.esperar(600);   // JIT y lote adaptativo
        const g = p.a.generation, t = performance.now();
        await p.esperar(ms);
        const porSegundo = (p.a.generation - g) * 1000 / (performance.now() - t);
        p.datos[nombre] = porSegundo.toFixed(porSegundo < 10 ? 1 : 0) + (p.a.isRunning ? '' : ' (se detuvo)');
        if (p.a.isRunning) p.a.stop();
        await p.esperar(200);
    };
    for (const modo of ['standard', 'hexagonal', 'triangle', 'langton', 'wireworld', 'rd2d', 'lenia'].filter(pedido)) {
        await p.modo(modo);
        p.sembrar();
        if (modo !== 'lenia') p.a.randomize(0.3);
        await medir(modo);
    }
    if (pedido('lenia3d')) {
        await p.modo('lenia');
        p.cambiar('leniaDims', '3');
        await p.hasta(() => p.a.lenia3dEngine?.state);
        await medir('lenia3d');
    }
    if (!pedido('ca3d')) return {};
    await p.modo('ca3d');
    p.cambiar('ca3dSize', '64');
    for (const celda of ['cube', 'pyramid', 'rhombic']) {
        p.cambiar('ca3dCell', celda);
        await p.hasta(() => p.a.ca3dEngine?.cell === celda);
        p.sembrar();
        // El primer ejemplo de pirámides se estabiliza y detiene la corrida; el 8 titila siempre
        p.cambiar('ca3dPreset', celda === 'pyramid' ? '8' : '0');
        await medir(`ca3d ${celda} 64`);
    }
    return {};
};
