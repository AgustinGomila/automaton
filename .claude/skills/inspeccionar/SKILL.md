---
name: inspeccionar
description: Corre la inspección de código de IntelliJ IDEA (idea64.exe inspect) sin abrir el IDE y muestra los avisos útiles, sin el ruido conocido. Usar cuando se pida inspeccionar el código, buscar código o CSS sin uso o variables CSS sin definir, o para ver qué avisos agrega un cambio.
---

# inspeccionar

```bash
node .claude/skills/inspeccionar/inspeccionar.mjs                # avisos útiles de la copia de trabajo
node .claude/skills/inspeccionar/inspeccionar.mjs --contra HEAD  # solo los que agrega el cambio, de todos los tipos
node .claude/skills/inspeccionar/inspeccionar.mjs --todo         # sin filtrar
```

Necesita Node 22+ e IntelliJ IDEA (o `IDEA_PATH` con la ruta de `idea64.exe`). Trabaja sobre una copia temporal con
configuración propia: no hace falta cerrar el IDE y el repo no se toca. Esa instancia no usa la licencia del usuario,
así que el IDE puede mostrar algún aviso más.

## Cómo leer el resultado

- Un aviso es un candidato, no un defecto: abrir el código antes de informarlo, y separar los defectos reales de la
  limpieza opcional.
- `JSUnusedGlobalSymbols` y `CssUnusedSymbol` ya vienen confirmados: el nombre no aparece en ningún otro lado. Falta
  descartar los que se arman por partes (`` `${modo}-mode` ``).
- El filtro cuenta nombres: no ve un método sin uso que se llama igual que otro, ni uno citado en un comentario.
- `VariableCssSinDefinir` lo agrega el script: IDEA da por definidas las variables que solo existen en `benchmark.html`.
- IDEA se saltea a veces algún archivo sin avisar. El script repite la pasada para los que faltan; si al final dice
  `SIN REVISAR`, esos archivos no tienen resultado: informarlo, no darlos por limpios.
- `ES6MissingAwait` y `JSIgnoredPromiseFromCall` suelen ser llamadas finales a propósito.
- No unificar código duplicado del camino de simulación o de dibujo sin medir: puede estar así por rendimiento.

## Después de corregir

- Quitar código puede dejar sin uso a lo que ese código llamaba: volver a correr hasta que no aparezca nada nuevo.
- Correr `probar-app`: quitar código sin uso no debe mover nada.
- Un tipo que resulte ser siempre ruido se agrega a `RUIDO` en `inspeccionar.mjs`; ortografía y gramática se apagan en
  `perfil.xml`.
