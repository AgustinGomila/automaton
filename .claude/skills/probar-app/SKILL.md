---
name: probar-app
description: Prueba la app en Chrome sin ventana y compara la copia de trabajo contra una revisión de git (simulación, dibujo y panel de cada modo). Usar después de cambiar scripts/, index.html o styles/ y antes de proponer un commit, o para medir gen/s antes y después de una optimización.
---

# probar-app

```bash
node .claude/skills/probar-app/probar.mjs                    # todas, contra HEAD (~40 s)
node .claude/skills/probar-app/probar.mjs lenia celdas3d     # solo esas
node .claude/skills/probar-app/probar.mjs --contra 87eb8ce   # otra base
node .claude/skills/probar-app/probar.mjs --velocidad lenia  # gen/s de esos modos (todos: ~3 min)
node .claude/skills/probar-app/probar.mjs --lista
```

Necesita Node 22+ y Chrome (o `CHROME_PATH`). No hace falta levantar un servidor.

## Cómo leer el resultado

| Estado | Significa |
|--------|-----------|
| `ok` | Misma salida que la base y sin errores nuevos en la consola |
| `CAMBIÓ` | Corre, pero dio otra cosa. Cada línea `~` es un campo |
| `ERROR` | Excepción, error de consola nuevo, o la prueba no llegó al final |

- Las dos versiones corren con el mismo azar, así que una diferencia viene del código. Decidir si es la que
  se buscaba: un cambio de aspecto debe mover `dibujo` pero no `contenido` ni `poblacion`; un refactor o una
  optimización no debe mover nada.
- Informar al usuario las diferencias esperadas y las inesperadas por separado; no dar por buena una sin explicarla.
- Mirar las capturas (la ruta sale al final) si cambió el dibujo o el panel.
- Una función nueva da `(no corre en la base: sin comparar)` si la prueba la usa: ahí solo se comprueba que ande.
- `--velocidad` muestra dos medidas por versión, intercaladas. Con diferencias menores que la que hay entre esas
  dos, no hay conclusión. No correr nada más en la máquina a la vez. No reemplaza la medición del usuario con el
  overlay (tecla I) para el costo de dibujo.

## Agregar una prueba

Un archivo en `pruebas/` que exporta `async (p) => salida`; la primera línea, `/** … */`, es su descripción en
`--lista`. `ayuda.js` documenta lo que ofrece `p`: `modo`, `cambiar`, `sembrar`, `pasos`, `reposo`, `estado`, `dibujo`.
Al sumar un modo a la app, agregarlo a `modos.js` y `transiciones.js`.

- La salida no puede depender del tiempo: `pasos(n)` en vez de `start()` y una espera.
- `sembrar()` antes de cada siembra, para que un cambio en una parte no altere las siguientes.
- Para algo puntual, un `.js` suelto fuera del repo: `probar.mjs ruta/a/prueba.js`. Con
  `--pagina tests/x/index.html`, sobre un prototipo.
