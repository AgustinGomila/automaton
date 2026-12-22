/** Lenia: tamaños, bordes, especies en la barra, colocar con clic, rotar, desplazar y Escape. */
export default async (p) => {
    const {a, $} = p;
    const salida = {};
    const botones = () => [...document.querySelectorAll('#patternsContainer .pattern-btn-horizontal')];
    const nombre = (b) => b.querySelector('.pattern-label-horizontal').textContent;
    const mundo = () => {
        const e = a.leniaEngine;
        return {grid: `${a.gridWidth}x${a.gridHeight}`, motor: `${e.width}x${e.height} ${e.wrapX}/${e.wrapY} fft ${e._fw}x${e._fh}`,
            celda: a.cellSize, masa: +e.mass.toFixed(2)};
    };
    const tamanos = () => [...$('leniaSize').options].map(o => o.textContent + (o.disabled ? ' (no)' : '')).join(' | ');

    await p.modo('lenia');
    salida.inicio = {...mundo(), tamanos: tamanos(), especies: botones().length};

    for (const borde of ['none', 'horizontal', 'vertical', 'both']) {
        p.cambiar('wrapModeSelect', borde);
        await p.reposo();
        salida[`borde ${borde}`] = {...mundo(), tamanos: tamanos()};
    }
    for (const lado of ['128', '512', '']) {
        p.cambiar('leniaSize', lado);
        await p.reposo();
        salida[`tamaño ${lado || 'auto'}`] = mundo();
    }

    // Colocar una especie rotada con clic, y otra: cambia la regla y conserva la primera
    a.clear();
    const lienzo = $('canvas').getBoundingClientRect(), lado = lienzo.width / a.gridWidth;
    const clic = (x, y) => {
        const en = {bubbles: true, clientX: lienzo.left + (x + 0.5) * lado, clientY: lienzo.top + (y + 0.5) * lado, button: 0};
        $('canvas').dispatchEvent(new MouseEvent('mousedown', {...en, buttons: 1}));
        document.dispatchEvent(new MouseEvent('mouseup', en));
    };
    botones().find(b => nombre(b) === 'Gyrorbium gyrans').click();
    p.tecla('r');
    salida.elegida = $('patternNameMini').textContent;
    clic(30, 40);
    salida.colocada = {...mundo(), regla: $('leniaRule').value};
    botones().find(b => nombre(b) === 'Orbium unicaudatus').click();
    clic(90, 90);
    await p.pasos(60);
    salida.segunda = {...mundo(), regla: $('leniaRule').value, dibujo: p.dibujo()};
    a.shiftGrid(37, -11);
    salida.desplazado = {...mundo(), dibujo: p.dibujo()};
    p.tecla('Escape');
    salida.escape = $('patternNameMini').textContent;

    // Plano: lo que toca el borde no aparece del otro lado; toroidal, sí
    for (const borde of ['none', 'both']) {
        p.cambiar('wrapModeSelect', borde);
        await p.reposo();
        const e = a.leniaEngine;
        e.clear();
        e.paint(1, e.height >> 1, 6, false);
        await p.pasos(5);
        salida[`otro lado ${borde}`] = +e.A.slice((e.width - 8) * e.height, e.width * e.height).reduce((s, v) => s + v, 0).toFixed(3);
    }

    p.sembrar();
    $('randomLeniaRuleBtn').click();
    await p.reposo();
    salida.aleatoria = {...mundo(), regla: $('leniaRule').value};
    await p.modo('standard');
    salida.barraEstandar = botones().length;
    return salida;
};
