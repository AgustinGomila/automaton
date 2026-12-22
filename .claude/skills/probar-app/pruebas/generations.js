/** Generations: entrar por estados, salir a otro modo y volver, con muestras de color y actividad. */
export default async (p) => {
    const panel = () => ({
        modo: p.a.specialMode, motor: document.body.dataset.engine, actividad: p.a.renderer.getConfig('showActivityEffect'),
        casilla: p.$('activityEffectToggle').checked, muestras: document.querySelectorAll('[id^=genSwatch]').length,
        binarias: !!document.getElementById('swatchBorn'),
    });
    const correr = async () => {
        p.sembrar();
        p.a.randomize(0.3);
        await p.pasos(5);
        return {...p.estado(), dibujo: p.dibujo()};
    };
    const salida = {antes: panel()};
    p.cambiar('generationsStates', '5');
    await p.hasta(() => p.a.specialMode === 'generations');
    await p.reposo();
    salida.entrada = {...panel(), ...await correr()};
    await p.modo('hexagonal');
    salida.hex = panel();
    await p.modo('standard');
    salida.vuelta = {...panel(), ...await correr()};
    return salida;
};
