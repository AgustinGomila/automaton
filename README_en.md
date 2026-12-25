# Interactive Cellular Automaton

![EN](https://flagcdn.com/w20/gb.png) English — ![ES](https://flagcdn.com/w20/es.png) [Español](README.md)

An interactive cellular automaton simulator that runs entirely in the browser, with no dependencies or build system.
Supports classic 2D B/S automata, eight special engines, independent rectangular grids, full grid editing, and ES/EN
internationalization.

**[Try it live](https://agustingomila.github.io/automaton/)**

---

## Features

### Standard 2D Automaton

- Over 30 predefined B/S rules: Conway B3/S23, HighLife, Day & Night, Kauffman, and many more
- Custom rule: define your own B/S parameters. Up to 9 neighbors, one digit per count (`B3/S23`); with larger
  neighborhoods, numbers and ranges separated by spaces (`34-45 50`), like Bosco's Rule at radius 5. Pasting a full
  rule into the B/S fields (or anywhere with "Custom" selected) applies it, in the same notations as an RLE header:
  `B345678/S014578`, `S23/B3`, Generations (`B2/S/C3`) or HROT (`R5,C0,S34-58,B34-45,NM`)
- "Random" button in every mode with an editable rule (Life-like/Generations/HROT, Hexagonal, Lenia, 3D, Langton,
  Wolfram, Triangular): it generates a random rule within the region of the mode's known rules (birth without B0/B1,
  ranges in large neighborhoods, σ proportional to μ in Lenia) and applies it; in Lenia and 3D, on a fresh seed
- Moore (8 neighbors) or Von Neumann (4 neighbors) neighborhood, with configurable radius (1–10)
- Rectangular grid: independent width and height with aspect-ratio lock and presets
- Fit to window: on startup and with the fit button the grid fills all available space; switching modes refits it
  to the cell geometry (Triangle and Hex rows have a different height), unless the size was set by hand
- Smoothed brush strokes: uses every position the mouse reports (not just one per frame) and joins them with a
  Catmull-Rom spline, so a fast stroke draws curves instead of straight lines; thin lines without L-shaped corners.
  Works in every mode, including Triangle and Hex. Each stroke is a single undo step
- Configurable toroidal wrap

### Special Engines

- **Wolfram 1D** — One-dimensional elementary automata (rules 0–255), vertical or horizontal evolution, free drawing
  as seed
- **RD-2D** — 2D Recursive Distinction with 16 states encoding N/S/E/W boundaries and XOR rule
- **ETA (Elementary Triangular Automaton)** — Triangular grid with Wolfram-style rules, edge and vertex modes,
  destroboscope
- **Generations** — Multi-state extension of B/S rules with N decay states and configurable color palette
- **Ulam-Warburton** — Two-dimensional fractal with free drawing and randomize
- **Langton's Ant** — Multi-agent, multi-color with configurable rules and presets
- **WireWorld** — Electronic circuit simulation with 4 states (empty, head, tail, conductor); free drawing, import and
  import of circuits in MCL, RLE and Golly macrocell (`.mc`) with their 4 states, and export in MCL
- **Hexagonal** — Life-like automaton on a hexagonal grid (6 neighbors, odd-r offset coordinates); B/S rules with
  digits 0–6, built-in presets, and free drawing on the hex geometry
- **3D Automata** — Cubic volume from 32³ to 256³ (128³ by default) with decay rules in `S/B/C/N` notation (26-neighbor
  Moore or 6-neighbor von Neumann), toroidal or closed edges, 19 examples from Softology and TanTanDev with their
  seeding, rule editable on the fly, and seeding by radius and density. Viewed with an orbit camera (rotate, pan, zoom,
  auto-rotate), colored by state, distance to center or live neighbors, with adjustable occlusion, a cut to see
  inside and optional cell edges (off by default). It follows the Effects panel cosmetics: palette, colors and activity
  effect
- **Pyramidal 3D** — Cell option of 3D mode: each cube is split into 6 pyramids with their apex at its center, and each
  has 5 face neighbors. Rules as `B135/S02` or by number (0 to 4095), with 12 examples: crystals and flakes growing
  from one cube (rules with B1) and oscillator blocks (without B1 nothing leaves the seeded cubes)
- **Rhombic dodecahedra 3D** — The third Cell option: 12-faced cells that fill space (the dense-packed spheres lattice),
  with 12 neighbors and `S/B/C` decay rules. It has ships: 14 examples with five different ships, among them one of
  Carter Bays's "Life 3333", colonies launching ships, and crystals. Random, single-ship or fleet seeding
- **Lenia** — Bert Chan's continuous automaton: states from 0 to 1, a radial kernel of radius R (up to thousands of
  neighbors) and a growth function with center and width. 51 species
  from [Chakazul/Lenia](https://github.com/Chakazul/Lenia)
  (one per taxonomic group, plus Orbium, Gyrorbium and Life patterns) downloaded when the mode is activated, in the
  panel selector and in the patterns bar (click on the canvas: placed there, rotated or mirrored, with its rule); rule
  editable on the fly (`R=13;T=10;b=1;m=0.15;s=0.015;kn=1;gn=1`), world with the 1:1, 2:1 or 4:1 ratio closest to
  the screen and longer side up to 1024 (Auto from the species), with the edges from the Edges selector: toroidal,
  cylindrical or flat (empty beyond the edge). The FFT requires power-of-2 sides on wrapping axes; on closed ones the
  world is R smaller and the FFT is padded with that strip of zeros, so it costs the same.
  Soft brush, random soup and an own 256-tone palette (Viridis, Inferno, Jet, Ocean, Monochrome).
  Population is the total mass
- **Lenia 3D** — The same rule with a spherical kernel in a toroidal cube (Space option of the Lenia panel): 64³ by
  default or 128³, slower. 34 3D species from Chakazul/Lenia (spheres, ovals, polyhedra, membranes), rule editable on
  the fly, add another creature at random and soup. Fog view (adjustable density) or surface view (threshold), a cut
  through the cube to see inside, follow the creature, and the camera and palette of the other modes

### Editing and Interaction

- Free drawing, paint bucket (flood fill), and rectangular selection
- Move, copy, and paste selected areas with extended-state support (Generations, WireWorld, Langton, RD-2D)
- Pattern rotation (right-click or R key) and horizontal mirror (Alt + right-click)
- Unlimited undo/redo history (Ctrl+Z / Ctrl+Shift+Z)
- Import patterns in RLE, Golly macrocell (`.mc`) and MCL formats, and export them in RLE and MCL (WireWorld). If the
  pattern does not fit, the grid grows; a file with the WireWorld rule activates WireWorld and loads its 4 states (like
  the prime number generator in `assets/primes.rle` and `assets/primes.mc`). The rule is exported in Golly notation:
  `B3/S23` for Moore radius 1 and HROT for every other neighborhood (`R5,C0,S34-58,B34-45,NM`, `NN`, `N@…`).
  Importing applies the file's rule with its neighborhood: B/S (also `S/B` and the `V` suffix), Generations
  (`/2/3`, `B2/S/C3`), HROT and Larger than Life with the Golly neighborhoods that are a set of neighbors: `NM`,
  `NN`, `N@…`, circular (`NC`), Euclidean (`N2`), checkerboards (`NB`, `ND`), cross (`N+`), saltire (`NX`),
  star (`N*`), hash (`N#`), hexagonal (`NH`), asterisk (`NA`) and tripod (`N3`), loaded as a custom neighborhood
- Predefined pattern library filtered by active mode
- Randomize with configurable density

### Performance

- **Dirty rendering**: only re-renders modified cells, tracked in a `DirtySet` (dense `Uint32Array` list + per-cell
  flag, no hashing); above 15% changed cells it switches to a full render
- **ImageData + Uint32Array**: pixel buffer rendering — replaces N× fillRect with 1× putImageData
- **Dirty bounding box**: putImageData with dirty-rect, uploading only the modified region to the framebuffer
- **WASM module** (`wasm-renderer.js`, source in `grid-fill.wat`): fill_full and fill_dirty compiled to WebAssembly
  with shared memory with ImageData (zero-copy). Active for every rectangular-grid mode; modes that color by state
  (RD-2D, Langton, WireWorld, Generations) resolve their palette inside WASM. Full renders always use WASM; dirty
  renders use it from 5% dirty cells upward (below that, JS is faster)
- **Pixel-based hexagonal rendering**: with small hexagons, a precomputed pixel→cell map and 1× putImageData instead
  of one vector path per cell
- **Lenia via real FFT** (`fft-convolution.js`): the kernel convolution is computed in the spectrum, at a cost
  independent of the radius; two real rows per complex FFT and columns transformed whole rows at a time (no column
  copies), radix-4 and without reordering. 512² drops from 34.7 ms with the complex FFT to ~5 ms, with the same
  evolution up to rounding. The state is quantized to 256 tones once per frame and painted through the WASM palette
  path.
  It skips empty columns and those the creature does not reach: ~2× faster with a single one, same result
- **Lenia 3D in a worker**: the real FFT convolution over three axes costs up to ~6.5 ms per step at 64³ and 55 ms at
  128³, so it does not share the frame with rendering: the worker runs the steps that fit in 14 ms and returns the state
  without copies. The FFT skips empty rows and those the creature does not reach (1.5× and ~3× faster with a single
  one). The shader skips empty space using the maximum of each 8³ block
- **3D mode**: incremental step (neighbor counts persist and are corrected only around cells that are born or die)
  that skips empty space without live neighbors in blocks; WebGL2 ray marching (DDA) over an `R8UI` 3D
  texture uploaded whole each generation, with the occlusion neighbors counted in the shader. With pyramidal cells,
  one byte per cube holds all 6 and the step is one lookup per cube in a 4096-entry table;
  rhombic dodecahedra reuse the incremental step over the even points of the volume
- **3D — WebAssembly SIMD step** (`automaton3d-step-wasm.js`, source in `automaton3d-step.wat`): for cubes and
  rhombic dodecahedra it applies the rule to 16 cells per instruction and adds neighbors by rows; 3 to 5× faster than
  JS, which remains the fallback without SIMD support
- **Set-free activity effect**: born/dying ages are tracked in `Uint32Array` lists + `Uint8Array` flags
- **Stable blocks** (`stable-tiles.js`): on the main thread, the standard-mode Moore radius 1 step splits the grid
  into 8×8 blocks and skips those that, together with their neighbors, match the state two generations back (still
  or period-2 oscillating): their next generation is already in the back buffer. Settled Life at 560×560 goes from
  334 to 960 gen/s; with high activity it falls back to the whole-grid step
- **Bit-packed worker**: with Moore radius 1 the worker stores 32 cells per word and computes 32 at a time with bit
  adders; the B/S rule is compiled to a bitwise expression. At 1600×850 it goes from ~60 to ~780 gen/s on a fresh
  soup
- **Pipelined worker**: in standard mode, grids with a side ≥ 600 cells compute in a Web Worker; at max speed it
  chains batches and tunes steps per frame (adaptive N) to sustain ~60 fps
- **Batched special modes**: they advance N steps per frame on the main thread with a single render and stats once
  per frame, with a time cap so the batch fits in the frame
- **Ulam-Warburton — frontier tracking O(perimeter)**: instead of scanning N² cells per step, maintains a
  `Set<number>` of candidates updated incrementally. At 1000×1000 the step time matches 400×400
- **RD-2D — single pass per step**: the hot-loop computes the 4 XOR neighbors inline, writes the binary grid and
  counts the population in the same column-major sweep
- **Neighborhoods with radius > 1**: Moore of any radius counts neighbors with a sliding box sum, O(N) regardless of
  the radius; Von Neumann and custom neighborhoods add shifted columns without modulo (Conway r3 ~35× faster)
- WebGL2 accelerated renderer for the triangular grid (Canvas 2D fallback); with small triangles it renders per
  pixel: the state is uploaded as a texture and a fragment shader resolves each pixel's triangle
- **Triangle — WebAssembly SIMD step** (`triangle-step-wasm.js`, source in `triangle-step.wat`): 16 triangles per
  instruction, with the grid living in WASM memory (columns are views, no copies); ~5× faster than JS, which remains
  the fallback without SIMD support
- Grid up to 2000×2000 cells
- 10 speed levels with steps-per-frame control

Details of each optimization, with measurements and the discarded ones, are in
[`docs/performance-optimizations.md`](docs/performance-optimizations.md) (Spanish).

### UI

- Responsive design: works on mobile and desktop; on touch screens, option menus are dropdown lists styled like the
  app instead of the system picker
- Installable as an app on phones and desktop, and works offline after the first visit (see
  [Install on a Phone](#install-on-a-phone))
- ES/EN internationalization with live switching
- Non-blocking temporary notifications
- Mode row below the header to pick the automaton type (Life-like 2D | Wolfram, RD-2D, Triangular, Hexagonal,
  Ulam-Warburton, Langton, WireWorld, Lenia | 3D); narrow screens show icons only. The left panel opens with the chosen
  mode's
  options: Rules in Life-like 2D, or each special mode's own panel
- Active mode indicator with rule details
- The left panel hides what has no effect in the active mode: neighborhood and radius outside Life-like, the worker in
  special modes, the influence area where the neighborhood is different (Wolfram, RD-2D, Triangular, Hexagonal,
  Langton, Lenia, 3D), the activity effect and the colors the mode does not use (e.g. WireWorld keeps only the
  background)
- Predefined color palettes (Classic, Ocean, Fire, Forest, Neon, Viridis, Monochrome) in the Effects panel: they set
  the dead, born, alive and dying colors, and the decay ramp of Generations and 3D mode. Editing a color makes it
  Custom; modes activated afterwards follow it, and the choice is saved in the browser (`localStorage`)
- Own palettes for the modes whose colors carry meaning, in each mode's panel, with a swatch per state: WireWorld
  (head, tail and conductor: Classic, Copper, Circuit, Neon, Monochrome), RD-2D (1 to 4 open borders), Langton (one
  color per rule state: Rainbow or Fire, Ocean, Viridis, Monochrome ramps) and Lenia (continuous ramp: Viridis,
  Inferno, Jet, Ocean, Monochrome). Each choice is saved separately
- Performance overlay (I key): gen/s, steps per frame, fps, jitter, step ms, render ms; button to copy the reading
  with its context (mode, grid, zoom, speed, browser)
- Population chart overlay (P key): cells per generation evolution, with full-run downsampling

---

## Controls

### Mouse and Keyboard on the Canvas

| Action                            | Result                                           |
|-----------------------------------|--------------------------------------------------|
| Left click                        | Draw cell or place selected pattern              |
| Right click                       | Rotate selected pattern 90°                      |
| Alt + Right click                 | Mirror selected pattern as currently shown       |
| Drag                              | Draw freely                                      |
| Ctrl + Click / Drag               | Erase cells                                      |
| Shift + Drag                      | Select rectangular area                          |
| Alt + Drag                        | Pan (scroll the view toroidally)                 |
| Alt + Wheel                       | Zoom centered on the pointer                     |
| Ctrl + Drag the selection         | Move the area                                    |
| Ctrl + Shift + Drag the selection | Copy the area                                    |
| Escape                            | Cancel selection, active pattern or paint bucket |
| Delete                            | Clear the selection content                      |
| R                                 | Rotate selected pattern                          |

In 3D mode the pointer moves the camera and the volume is not edited cell by cell (it is seeded):

| Action                          | Result                       |
|---------------------------------|------------------------------|
| Drag                            | Rotate the camera            |
| Right click or Shift + Drag     | Pan the camera               |
| Wheel / Pinch                   | Zoom in or out               |
| Double click or Recenter button | Back to the initial framing  |
| A                               | Reseed                       |
| G                               | Cell edges (3D panel option) |

Lenia 3D uses the same camera controls; **A** seeds a soup and **C** clears the world.

In Lenia the brush deposits a soft bell of the panel's radius and the patterns bar shows the species; there is no
bucket, selection or undo:

| Action                            | Result                                            |
|-----------------------------------|---------------------------------------------------|
| Click / Drag                      | Soft brush                                        |
| Ctrl + Click / Drag               | Erase                                             |
| Click with a species from the bar | Places it there, keeping the world, with its rule |
| R / Right click (Alt: mirror)     | Rotate or mirror the chosen species               |
| Alt + Drag                        | Pan the world (toroidal)                          |
| A                                 | Random soup in the center                         |
| C                                 | Clear the world                                   |

### Global Shortcuts

| Key              | Action                 |
|------------------|------------------------|
| Space            | Run / Pause            |
| S                | Next step              |
| +                | Increase speed         |
| -                | Decrease speed         |
| Ctrl + Z         | Undo                   |
| Ctrl + Shift + Z | Redo                   |
| A                | Random                 |
| B                | Paint bucket           |
| I                | Performance overlay    |
| P                | Population chart       |
| C                | Clear                  |
| G                | Show / Hide grid       |
| H                | Show / Hide highlights |
| ?                | Help                   |

---

## Install on a Phone

Open [the app](https://agustingomila.github.io/automaton/) in the phone's browser:

- **Android** (Chrome, Edge, Samsung Internet): "Install app" button at the end of the menu panel, or "Install app" in
  the browser menu
- **iPhone / iPad**: Share → "Add to Home Screen"

It gets its own icon, opens full screen and works offline. It updates itself when opened with a connection.

---

## Stack

- **Language**: JavaScript ES Modules (ES2022+), HTML5, CSS3
- **Rendering**: Canvas 2D API, WebGL2, WebAssembly (WAT)
- **Concurrency**: Web Workers
- **No frameworks, no build system, no external dependencies**

---

## Architecture

### ES Modules

The project uses native browser ES Modules. The entry point is `scripts/main.js`
(`<script type="module">`). No bundler — the browser resolves the import graph directly.
This requires serving files from an HTTP server (does not work from `file://`).

The worker (`automaton-worker.js`) remains a classic script — it runs in an independent Worker context
where it doesn't need to import modules from the main thread.

### Layers

```
main.js  ←  single entry point
│
├── rulesLoader / patternLoader    ← data loaded before building the UI
├── PatternManager                 ← pattern library filtered by mode
├── CellularAutomaton              ← main coordinator
│   ├── CellularAutomatonCore      ← B/S math engine
│   ├── GridRenderer               ← canvas/wasm rendering
│   ├── GridWorkerManager          ← offload to worker
│   ├── SpecialEngineManager       ← special engine lifecycle
│   ├── StateManager               ← undo/redo history
│   ├── AnimationLoop              ← RAF loop
│   ├── SimulationLimiter          ← generation/population limits
│   └── EditCoordinator            ← grid editing operations
│
└── UIController                   ← UI coordinator
    ├── CanvasController           ← mouse/touch interaction
    ├── DisplayController          ← header and statistics
    ├── SpecialModeController      ← special mode activation
    ├── GridController             ← dimensions and zoom
    ├── RuleController             ← B/S rule selector
    ├── NeighborhoodController     ← neighborhood selector
    ├── ImportExportController     ← RLE / MC / MCL
    ├── EffectsController          ← colors and visual effects
    └── PopulationChart            ← population chart
```

Controllers receive callbacks injected through their constructor instead of referencing each other; the instance is
exposed as `window.app` (`app.automaton`, `app.uiController`).

### Grid Layout

The grid is column-major: `grid[x]` is a `Uint8Array` holding column `x` (`grid[x][y]`). Flat buffers (WASM,
workers) use the index `i = x·gh + y`, and changed cells are passed packed as `(x << 16) | y`. Hot loops iterate by
column.

### Simulation Loop

`AnimationLoop` (RAF) triggers steps according to the speed level: levels 1–5 are paced by interval, and 6–10 run on
every frame with 1, 2, 4, 8 and 16 steps per frame.

- **Standard mode** (B/S rules): `CellularAutomatonCore` on the main thread, or `automaton-worker.js` when
  `max(width, height) ≥ AppConfig.WORKER.THRESHOLD` (600). At max speed the worker is pipelined and steps per frame
  self-tune to sustain ~60 fps.
- **Special modes**: `SpecialEngineManager.stepActive()` advances the active engine and returns a step descriptor
  (generation, population, changed cells, whether it continues). They run on the main thread in time-capped batches
  (`WORKER.MAIN_THREAD_FRAME_MS`). The exception is Lenia 3D, which computes in its own worker: the loop requests steps
  and the state arrives later through `onEngineUpdate()`.

Multi-state engines on the rectangular grid (RD-2D, Langton, WireWorld, Generations) keep their own `stateGrid`
synced with the binary grid and color through `renderer.setColorProvider(fn, {columns, palette})`. Triangle and
Hexagonal have their own geometry: they bring their own grid manager and renderer, which replaces the automaton's
while the mode is active; resize, zoom, mouse coordinates and drawing are delegated to the grid manager. 3D mode also
replaces the renderer: a WebGL2 canvas covers the canvas area and takes the mouse for the camera, the volume lives in
its own engine, and tools that only work on the 2D grid are hidden (`mode-3d` class on `body`); Lenia 3D does the same
and
shares its renderer base (`VolumeRendererBase`). 2D Lenia draws on the
rectangular grid without using `grid[][]`: its continuous state lives in the engine, the app grid takes the world's
size (and
returns to its size on exit) and the renderer reads the quantized state as a palette source.

### Event Bus

Cross-layer communication uses `eventBus` (singleton exported from `event-bus.js`); event names live in the `Events`
constant of the same module.

| Event                           | Emitted by                                           | Consumed by                     |
|---------------------------------|------------------------------------------------------|---------------------------------|
| `rules:loaded`                  | RulesLoader                                          | CellularAutomaton, UIController |
| `automaton:ready`               | CellularAutomaton                                    | main.js                         |
| `app:ready`                     | main.js                                              | grid-autofit.js, UIController   |
| `stats:updated`                 | CellularAutomaton, TriangleEngine                    | UIController, PopulationChart   |
| `perf:update`                   | CellularAutomaton                                    | UIController                    |
| `automaton:ruleChanged`         | CellularAutomaton, EditCoordinator, CanvasController | UIController                    |
| `automaton:runningChanged`      | CellularAutomaton, EditCoordinator, UI controllers   | UIController                    |
| `automaton:resized`             | CellularAutomaton                                    | UIController, GridController    |
| `automaton:neighborhoodChanged` | CellularAutomaton                                    | UIController                    |
| `automaton:wrapChanged`         | UIController                                         | UIController                    |
| `automaton:modeChanged`         | SpecialModeController                                | CanvasController                |
| `automaton:filterChanged`       | SpecialModeUI, RuleController                        | PatternManager, UIController    |
| `pattern:selected`              | PatternManager                                       | PatternManager, UIController    |
| `pattern:rotationChanged`       | UIController, CanvasController                       | PatternManager                  |
| `pattern:updated`               | PatternManager                                       | PatternManager, UIController    |
| `pattern:cleared`               | PatternManager                                       | UIController                    |
| `patterns:rendered`             | PatternManager                                       | UIController                    |

### Lazy Loading of Special Engines

`SpecialEngineManager` loads engines with dynamic `import()` the first time they are activated.
The browser caches the module — subsequent activations of the same mode produce no additional
network requests.

Triangle, Hexagonal, 3D and Lenia 3D modes use `Promise.all([...])` to load all their modules in parallel
(engine, grid manager and renderer).

---

## Project Structure

```
automaton/
├── index.html                          # Main entry point, UI structure
├── benchmark.html                      # Engine benchmark: step, render, GPU and gen/s
├── manifest.webmanifest                # Installable app: name, icons and colors
├── sw.js                               # Service worker: copy for offline use
├── assets/
│   ├── rules.json                      # Predefined B/S rules
│   ├── patterns.json                   # Pattern library
│   ├── lenia-species.json              # Lenia species (Chakazul/Lenia, MIT)
│   └── lenia3d-species.json            # Lenia 3D species (Chakazul/Lenia, MIT)
├── docs/
│   └── performance-optimizations.md    # Optimization log with measurements
├── images/                             # Favicon, app icons and sample animations
├── styles/
│   └── main.css                        # Global styles
│
└── scripts/
    ├── main.js                         # ESM bootstrap: loads data, instantiates modules
    ├── grid-autofit.js                 # Auto-fits grid to available space on load
    │
    ├── utils/
    │   ├── config.js                   # AppConfig: limits, defaults and colors (export const)
    │   ├── circular-array.js           # Circular buffer for population history
    │   └── dirty-set.js                # DirtySet: set of cell indices without hashing
    │
    ├── infrastructure/
    │   ├── event-bus.js                # EventBus singleton with on() / once() / emit()
    │   └── workers/
    │       ├── automaton-worker.js     # Standard worker (classic script, no ESM)
    │       ├── grid-worker-manager.js  # Standard worker manager
    │       └── lenia3d-worker.js       # Lenia 3D worker (module)
    │
    ├── core/
    │   ├── cellular-automaton.js       # CA core: applies B/S rules, double buffer
    │   ├── grid-manager.js             # Uint8Array[] grid, serialization, toroidal shift
    │   ├── neighborhood-calculator.js  # Moore / Von Neumann with configurable radius
    │   ├── stable-tiles.js             # Skipping stable blocks in the Moore r1 step
    │   ├── fft-convolution.js          # Toroidal 2D convolution via real FFT (Lenia)
    │   ├── fft-convolution-3d.js       # The same in 3D (Lenia 3D)
    │   ├── hex-grid-manager.js         # Pointy-top hexagonal grid
    │   ├── triangle-grid-manager.js    # Triangular grid with neighborhood logic
    │   └── engines/
    │       ├── rule-engine.js          # B/S rule engine with Moore r1 fastpath
    │       ├── special-engine-manager.js # Engine lifecycle, dynamic import()
    │       ├── wolfram-engine.js       # Wolfram 1D (rules 0-255)
    │       ├── rd2d-engine.js          # RD-2D 16 states, inlined neighbors, column-major
    │       ├── ulam-warburton-engine.js # UW fractal, O(perimeter) frontier tracking
    │       ├── langton-engine.js       # Multi-agent multi-color Langton's Ant
    │       ├── wireworld-engine.js     # WireWorld 4 states
    │       ├── hex-engine.js           # Hexagonal Life-like (6 neighbors, odd-r)
    │       ├── automaton3d-engine.js   # 3D S/B/C/N engine: incremental step skipping empty space
    │       ├── automaton3d-step-wasm.js # Cube and dodecahedra step in WASM SIMD (volume in its memory)
    │       ├── automaton3d-step.wat    # WAT source of the 3D step (embedded as base64)
    │       ├── pyramid3d-engine.js    # 3D pyramid engine: 6 per cube, table-driven step
    │       ├── rhombic3d-engine.js    # 3D rhombic dodecahedra engine: 12 neighbors, ships
    │       ├── lenia-engine.js         # Lenia: continuous float64 state, kernel and growth
    │       ├── lenia3d-engine.js       # Lenia 3D: main-thread engine, requests steps from the worker
    │       ├── lenia3d-simulation.js   # Lenia 3D: state, spherical kernel and step (in the worker)
    │       ├── triangle-engine.js      # ETA engine, column-major step
    │       ├── triangle-step-wasm.js   # Triangle step in WASM SIMD (grids in its memory)
    │       ├── triangle-step.wat       # WAT source of the Triangle step (embedded as base64)
    │       └── generations-engine.js   # Multi-state Generations
    │
    ├── rendering/
    │   ├── grid-renderer.js            # Canvas 2D, dirty rendering, activity effect
    │   ├── wasm-renderer.js            # WASM fill_full/fill_dirty, zero-copy ImageData
    │   ├── grid-fill.wat               # WAT source of the WASM module (embedded as base64)
    │   ├── hex-renderer.js             # Hexagonal: pixel-based (small radius) or vector path
    │   ├── triangle-renderer.js        # Canvas 2D for triangular grid (fallback)
    │   ├── triangle-webgl2-renderer.js # WebGL2 instanced for triangular grid
    │   ├── volume-renderer-base.js     # Base of the volume renderers: canvas, camera, area, GPU
    │   ├── lenia3d-renderer.js         # Lenia 3D: surface or fog via ray marching
    │   ├── volume-webgl2-renderer.js   # 3D mode: WebGL2 ray marching of the volume
    │   ├── volume-shaders.js          # 3D mode: shaders per cell type (cube, pyramid, dodecahedron)
    │   ├── orbit-camera.js             # Orbit camera of the 3D modes (rotate, pan, zoom)
    │   └── visible-viewport.js         # Visible canvas region: Hex and Triangle draw only what is visible
    │
    ├── app/
    │   ├── automaton.js                # CellularAutomaton: main coordinator
    │   ├── automaton-loop.js           # AnimationLoop (RAF + stepsPerFrame)
    │   ├── simulator-limiter.js        # Generation and population limits
    │   ├── state-manager.js            # Undo/redo, copy/paste with engineStates
    │   └── edit-coordinator.js         # Randomize, clear, import, export, shift, undo/redo
    │
    ├── config/
    │   ├── rules.js                    # B/S parse utilities (parseRuleString, etc.)
    │   ├── rules-loader.js             # rulesLoader singleton, emits rules:loaded
    │   ├── rules3d.js                  # 3D S/B/C/N rules: parsing and examples with their seeding
    │   ├── palettes.js                 # Shared per-state palettes (2D and 3D) and decay ramp
    │   ├── mode-palettes.js            # Own palettes for WireWorld, RD-2D, Langton and Lenia
    │   ├── lenia-rules.js              # One-line Lenia rule and species RLE decoder
    │   ├── random-rules.js             # Random rules for each mode's "Random" button
    │   ├── patterns.js                 # PatternManager, rotateMatrix, getPatternWithRotation
    │   └── pattern-loader.js           # patternLoader singleton, emits patterns:loaded
    │
    └── ui/
        ├── i18n.js                     # i18n singleton + t(), notifies changes via onLocaleChange()
        ├── ui-controller.js            # Main UI coordinator
        ├── canvas-controller.js        # Mouse/touch, drawing, pan, selection
        ├── drawing-tool.js             # Bresenham brush without L-shaped corners + flood fill
        ├── stroke-smoother.js          # Stroke smoothing (centripetal Catmull-Rom spline)
        ├── selection-manager.js        # Rectangular selection, drag, copy/paste
        ├── display-controller.js       # Header: rule, neighborhood, active mode
        ├── special-mode-controller.js  # Special mode activation/deactivation
        ├── special-mode-ui.js          # Panels, toggles, mode indicators
        ├── ca3d-controller.js          # 3D mode panel: rule, volume, seeding and view
        ├── lenia-controller.js         # Lenia panel: species, rule, world and brush
        ├── lenia3d-controller.js       # Lenia 3D panel: species, rule, cube and view
        ├── grid-controller.js          # Grid dimensions, zoom, autofit
        ├── grid-fit.js                 # Grid size that fits on screen per geometry (rect, triangle, hex)
        ├── import-export-controller.js # RLE, MC and MCL import; RLE and MCL export
        ├── rule-neighborhood-controller.js # B/S selector and neighborhood grid
        ├── effects-controller.js       # Colors, activity effect, influence area
        ├── responsive-controller.js    # Mobile/desktop adaptation
        ├── select-menu.js              # Option list for <select> elements on touch screens
        ├── install-controller.js       # "Install app" button and service worker registration
        ├── population-chart.js         # Population chart overlay (P key)
        ├── welcome-modal.js            # Welcome modal
        ├── rle-codec.js                # RLE codec (two-state and multistate)
        ├── macrocell-codec.js          # Golly macrocell decoder (.mc)
        └── mcl-codec.js                # MCL codec (WireWorld)
```

---

## Deployment

The project requires no build. To serve locally:

```bash
# Python
python3 -m http.server 8080

# Node.js
npx serve .

# VS Code
# Live Server extension → right-click index.html → "Open with Live Server"
```

> ES Modules do not work from `file://`. An HTTP server is required.

The server must serve `.js` files with `Content-Type: application/javascript`.
The worker path in `GridWorkerManager` is relative to the HTML document (not to the module that instantiates
it) — keep this convention.

---

## Development

There is no build, linter or test suite. Syntax is checked with Node:

```bash
node --input-type=module --check < scripts/path/to/module.js    # ESM modules
node --check scripts/infrastructure/workers/automaton-worker.js # workers (classic scripts)
```

- **Benchmark**: `benchmark.html` (also linked from the help modal) measures step avg/p95, render avg,
  time until the GPU finishes (WebGL2) and gen/s per engine, including Lenia, Lenia 3D and the three 3D cells.
  Every optimization is validated with A/B parity (same seed, interleaved runs, ≥2 repetitions) and logged in
  [`docs/performance-optimizations.md`](docs/performance-optimizations.md), including the discarded ones. Canvas
  rasterization cost can only be measured in the browser, with the performance overlay (I key).
- **WASM**: the source is `scripts/rendering/grid-fill.wat`; the binary is embedded as base64 in
  `WasmRenderer.WASM_BASE64`. After changing the WAT: `wat2wasm grid-fill.wat -o grid-fill.wasm` and replace the
  base64. The Triangle and 3D steps follow the same scheme, compiled with `wat2wasm --enable-simd`:
  `scripts/core/engines/triangle-step.wat` → `TriangleStepWasm.WASM_BASE64` and `automaton3d-step.wat` →
  `Automaton3DStepWasm.WASM_BASE64`.
- **UI text**: added to both dictionaries in `scripts/ui/i18n.js` (es and en) and referenced from `index.html` with
  `data-i18n`.

---

## References

- Conway's Game of Life: [Wikipedia](https://en.wikipedia.org/wiki/Conway%27s_Game_of_Life)
- Automaton rules: [LifeWiki](https://conwaylife.com/wiki/)
- Wolfram Automata: [Wikipedia](https://en.wikipedia.org/wiki/Elementary_cellular_automaton)
- Triangular automata: [triangular-automata.net](https://triangular-automata.net)
- Louis Kauffman: [Mathematics Genealogy](https://www.mathgenealogy.org/id.php?id=4492)
- Rhombic dodecahedra: Carter Bays, [Patterns for Simple Cellular Automata in a Universe of Dense-Packed
  Spheres](https://www.complex-systems.com/abstracts/v01_i05_a01/), Complex Systems 1 (1987)
- 3D automata: [Softology](https://softologyblog.wordpress.com/2019/12/28/3d-cellular-automata-3/),
  [TanTanDev/3d_celluar_automata](https://github.com/TanTanDev/3d_celluar_automata),
  [williamyang98/3D-Cellular-Automata](https://github.com/williamyang98/3D-Cellular-Automata)
- Lenia: [Wikipedia](https://en.wikipedia.org/wiki/Lenia), [Chakazul/Lenia](https://github.com/Chakazul/Lenia) (code and
  species, MIT © 2018 Bert Chan), B. W.-C. Chan, *Lenia — Biology of Artificial Life*, Complex Systems 28(3), 2019
- Ruliology: [Wolfram Writings](https://writings.stephenwolfram.com/2026/01/what-is-ruliology/)