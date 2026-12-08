;; grid-fill.wat — Fuente del módulo WASM embebido en wasm-renderer.js.
;;
;; Compilar (wabt):  wat2wasm grid-fill.wat -o grid-fill.wasm
;; y pegar el base64 del .wasm en WasmRenderer.WASM_BASE64.
;;
;; Layout (offsets en bytes, los define WasmRenderer._calcLayout):
;;   pix    Uint32 RGBA LE, row-major, (gw·cs) × (gh·cs) — compartido con ImageData
;;   grid   Uint8, column-major (i = x·gh + y) — 0 muerta / ≠0 viva
;;   act    Uint8 — edad desde el nacimiento (efecto de actividad)
;;   dy     Uint8 — edad desde la muerte
;;   dirty  Uint32 — índices planos sucios (solo fill_dirty)
;;   state  Uint8, column-major — estado propio del motor (RD-2D, Langton…)
;;   pal    Uint32[256] — color por estado; 0 = sin color propio
;;
;; Color de la celda i:
;;   1. con $pal ≠ 0: pal[state[i]] si es ≠ 0 (color propio del motor);
;;   2. si no, color base: viva → born (act[i] < cooldown) | alive;
;;                         muerta → dying (dy[i] < cooldown) | dead;
;;      sin $showAct, solo alive/dead.
;; Con $pal = 0 se ignoran $state y la paleta (Conway, Wolfram, Ulam-Warburton).
;; $pal nunca vale 0 como offset real: el pixel buffer ocupa el inicio.
;;
;; El cálculo de color está inline en ambos exports (block con resultado): una
;; llamada por celda duplicaba el costo de fill_full (V8 no siempre inlinea WASM).

(module
  (import "env" "memory" (memory 1))

  ;; Escribe el bloque cs×cs de la celda (x, y) con el color $c (cs > 1).
  (func $writeBlock
    (param $pix i32) (param $cw i32) (param $cs i32)
    (param $x i32) (param $y i32) (param $c i32)
    (local $px0 i32) (local $py0 i32) (local $r i32) (local $q i32) (local $row i32)
    (local.set $px0 (i32.mul (local.get $x) (local.get $cs)))
    (local.set $py0 (i32.mul (local.get $y) (local.get $cs)))
    (local.set $r (i32.const 0))
    (block $rows_done
      (loop $rows
        (br_if $rows_done (i32.ge_u (local.get $r) (local.get $cs)))
        ;; dirección del primer píxel de la fila del bloque
        (local.set $row
          (i32.add (local.get $pix)
            (i32.shl
              (i32.add
                (i32.mul (i32.add (local.get $py0) (local.get $r)) (local.get $cw))
                (local.get $px0))
              (i32.const 2))))
        (local.set $q (i32.const 0))
        (block $cols_done
          (loop $cols
            (br_if $cols_done (i32.ge_u (local.get $q) (local.get $cs)))
            (i32.store
              (i32.add (local.get $row) (i32.shl (local.get $q) (i32.const 2)))
              (local.get $c))
            (local.set $q (i32.add (local.get $q) (i32.const 1)))
            (br $cols)))
        (local.set $r (i32.add (local.get $r) (i32.const 1)))
        (br $rows))))

  ;; Render completo: fondo $dead y luego cada celda cuyo color ≠ $dead.
  (func (export "fill_full")
    (param $gw i32) (param $gh i32) (param $cs i32)
    (param $dead i32) (param $alive i32) (param $born i32) (param $dying i32)
    (param $showAct i32) (param $cooldown i32)
    (param $pix i32) (param $grid i32) (param $act i32) (param $dy i32)
    (param $state i32) (param $pal i32)
    (local $cw i32) (local $n i32) (local $k i32)
    (local $x i32) (local $y i32) (local $i i32) (local $c i32)

    (local.set $cw (i32.mul (local.get $gw) (local.get $cs)))
    (local.set $n (i32.mul (local.get $cw) (i32.mul (local.get $gh) (local.get $cs))))

    ;; Fondo
    (local.set $k (i32.const 0))
    (block $bg_done
      (loop $bg
        (br_if $bg_done (i32.ge_u (local.get $k) (local.get $n)))
        (i32.store
          (i32.add (local.get $pix) (i32.shl (local.get $k) (i32.const 2)))
          (local.get $dead))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $bg)))

    ;; Celdas, column-major (layout del grid)
    (local.set $x (i32.const 0))
    (block $x_done
      (loop $xs
        (br_if $x_done (i32.ge_u (local.get $x) (local.get $gw)))
        (local.set $i (i32.mul (local.get $x) (local.get $gh)))
        (local.set $y (i32.const 0))
        (block $y_done
          (loop $ys
            (br_if $y_done (i32.ge_u (local.get $y) (local.get $gh)))

            (local.set $c
              (block $color (result i32)
                (if (local.get $pal)
                  (then
                    (local.set $c
                      (i32.load
                        (i32.add (local.get $pal)
                          (i32.shl
                            (i32.load8_u (i32.add (local.get $state) (local.get $i)))
                            (i32.const 2)))))
                    (if (local.get $c) (then (br $color (local.get $c))))))
                (if (i32.load8_u (i32.add (local.get $grid) (local.get $i)))
                  (then
                    (if (i32.eqz (local.get $showAct)) (then (br $color (local.get $alive))))
                    (br $color
                      (select (local.get $born) (local.get $alive)
                        (i32.lt_u
                          (i32.load8_u (i32.add (local.get $act) (local.get $i)))
                          (local.get $cooldown))))))
                (if (i32.eqz (local.get $showAct)) (then (br $color (local.get $dead))))
                (select (local.get $dying) (local.get $dead)
                  (i32.lt_u
                    (i32.load8_u (i32.add (local.get $dy) (local.get $i)))
                    (local.get $cooldown)))))

            (if (i32.ne (local.get $c) (local.get $dead))
              (then
                (if (i32.eq (local.get $cs) (i32.const 1))
                  (then
                    (i32.store
                      (i32.add (local.get $pix)
                        (i32.shl
                          (i32.add (i32.mul (local.get $y) (local.get $cw)) (local.get $x))
                          (i32.const 2)))
                      (local.get $c)))
                  (else
                    (call $writeBlock (local.get $pix) (local.get $cw) (local.get $cs)
                      (local.get $x) (local.get $y) (local.get $c))))))

            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (local.set $y (i32.add (local.get $y) (i32.const 1)))
            (br $ys)))
        (local.set $x (i32.add (local.get $x) (i32.const 1)))
        (br $xs))))

  ;; Render diferencial: repinta las $count celdas de $dirty (aunque su color
  ;; sea $dead) y devuelve su bounding box en celdas, empaquetado en i64:
  ;;   bits 0-15 minX | 16-31 minY | 32-47 maxX | 48-63 maxY
  (func (export "fill_dirty")
    (param $dirty i32) (param $count i32)
    (param $gh i32) (param $cs i32) (param $gw i32)
    (param $dead i32) (param $alive i32) (param $born i32) (param $dying i32)
    (param $showAct i32) (param $cooldown i32)
    (param $pix i32) (param $grid i32) (param $act i32) (param $dy i32)
    (param $state i32) (param $pal i32)
    (result i64)
    (local $cw i32) (local $k i32) (local $i i32) (local $x i32) (local $y i32) (local $c i32)
    (local $minX i32) (local $minY i32) (local $maxX i32) (local $maxY i32)

    (local.set $cw (i32.mul (local.get $gw) (local.get $cs)))
    (local.set $minX (i32.const 0x7fffffff))
    (local.set $minY (i32.const 0x7fffffff))
    (local.set $maxX (i32.const 0))
    (local.set $maxY (i32.const 0))

    (local.set $k (i32.const 0))
    (block $done
      (loop $cells
        (br_if $done (i32.ge_u (local.get $k) (local.get $count)))
        (local.set $i
          (i32.load (i32.add (local.get $dirty) (i32.shl (local.get $k) (i32.const 2)))))
        (local.set $x (i32.div_u (local.get $i) (local.get $gh)))
        (local.set $y (i32.rem_u (local.get $i) (local.get $gh)))

        (local.set $c
          (block $color (result i32)
            (if (local.get $pal)
              (then
                (local.set $c
                  (i32.load
                    (i32.add (local.get $pal)
                      (i32.shl
                        (i32.load8_u (i32.add (local.get $state) (local.get $i)))
                        (i32.const 2)))))
                (if (local.get $c) (then (br $color (local.get $c))))))
            (if (i32.load8_u (i32.add (local.get $grid) (local.get $i)))
              (then
                (if (i32.eqz (local.get $showAct)) (then (br $color (local.get $alive))))
                (br $color
                  (select (local.get $born) (local.get $alive)
                    (i32.lt_u
                      (i32.load8_u (i32.add (local.get $act) (local.get $i)))
                      (local.get $cooldown))))))
            (if (i32.eqz (local.get $showAct)) (then (br $color (local.get $dead))))
            (select (local.get $dying) (local.get $dead)
              (i32.lt_u
                (i32.load8_u (i32.add (local.get $dy) (local.get $i)))
                (local.get $cooldown)))))

        (if (i32.eq (local.get $cs) (i32.const 1))
          (then
            (i32.store
              (i32.add (local.get $pix)
                (i32.shl
                  (i32.add (i32.mul (local.get $y) (local.get $cw)) (local.get $x))
                  (i32.const 2)))
              (local.get $c)))
          (else
            (call $writeBlock (local.get $pix) (local.get $cw) (local.get $cs)
              (local.get $x) (local.get $y) (local.get $c))))

        (if (i32.lt_u (local.get $x) (local.get $minX)) (then (local.set $minX (local.get $x))))
        (if (i32.gt_u (local.get $x) (local.get $maxX)) (then (local.set $maxX (local.get $x))))
        (if (i32.lt_u (local.get $y) (local.get $minY)) (then (local.set $minY (local.get $y))))
        (if (i32.gt_u (local.get $y) (local.get $maxY)) (then (local.set $maxY (local.get $y))))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $cells)))

    (i64.or
      (i64.shl
        (i64.or
          (i64.shl (i64.extend_i32_u (local.get $maxY)) (i64.const 16))
          (i64.extend_i32_u (local.get $maxX)))
        (i64.const 32))
      (i64.or
        (i64.shl (i64.extend_i32_u (local.get $minY)) (i64.const 16))
        (i64.extend_i32_u (local.get $minX)))))
)
