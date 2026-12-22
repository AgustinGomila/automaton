;; Paso del modo 3D (cubos y dodecaedros rómbicos) con SIMD: 16 celdas por instrucción.
;; Mismo resultado que el paso en JS de Automaton3DEngine, que queda como respaldo.
;; Host: automaton3d-step-wasm.js (binario embebido en base64).
;;
;; Layout (lo arma el host), con todo alineado a 16:
;;   0..31   nacimiento por cantidad de vecinos (0xFF = nace), hasta 31
;;   32..63  supervivencia, igual
;;   64      salida de scan: índice en `changes` de la primera muerta
;;   68      salida de scan: variación de la población
;;   state, neighbors: n bytes cada uno (n múltiplo de 16), i = x + sx·(y + sy·z)
;;   changes: n Int32
;;
;; Compilar: wat2wasm --enable-simd automaton3d-step.wat -o automaton3d-step.wasm (o el
;; paquete npm wabt fuera del repo: parseWat + toBinary con {simd: true})
(module
  (import "env" "memory" (memory 1))

  ;; Tabla de 32 entradas en dos mitades: swizzle da 0 con índices ≥ 16, así que cada
  ;; mitad responde solo por los suyos (v − 16 da la vuelta si v < 16)
  (func $lookup (param $lo v128) (param $hi v128) (param $v v128) (result v128)
    (v128.or
      (i8x16.swizzle (local.get $lo) (local.get $v))
      (i8x16.swizzle (local.get $hi) (i8x16.sub (local.get $v) (i8x16.splat (i32.const 16))))))

  ;; Aplica la regla a todo el volumen. Anota las nacidas desde el principio de `changes`
  ;; y las que salen del estado 1 desde el final; devuelve la cantidad de nacidas.
  ;; dieTo: estado de una viva que no sobrevive. skip ≠ 0: saltea los bloques vacíos
  ;; (solo vale sin nacimiento con 0 vecinos).
  (func (export "scan")
        (param $state i32) (param $neighbors i32) (param $changes i32) (param $n i32)
        (param $states i32) (param $dieTo i32) (param $skip i32)
        (result i32)
    (local $i i32) (local $m i32) (local $bornPtr i32) (local $diedPtr i32) (local $pop i32)
    (local $s v128) (local $nb v128) (local $dead v128) (local $live v128)
    (local $born v128) (local $died v128) (local $next v128) (local $out v128)
    (local $birthLo v128) (local $birthHi v128) (local $surviveLo v128) (local $surviveHi v128)
    (local $vStates v128) (local $vDieTo v128) (local $ones v128)

    (local.set $birthLo (v128.load (i32.const 0)))
    (local.set $birthHi (v128.load (i32.const 16)))
    (local.set $surviveLo (v128.load (i32.const 32)))
    (local.set $surviveHi (v128.load (i32.const 48)))
    (local.set $vStates (i8x16.splat (local.get $states)))
    (local.set $vDieTo (i8x16.splat (local.get $dieTo)))
    (local.set $ones (i8x16.splat (i32.const 1)))
    (local.set $bornPtr (local.get $changes))
    (local.set $diedPtr (i32.add (local.get $changes) (i32.shl (local.get $n) (i32.const 2))))

    (block $done
      (loop $blocks
        (br_if $done (i32.ge_u (local.get $i) (local.get $n)))
        (local.set $s (v128.load (i32.add (local.get $state) (local.get $i))))
        (local.set $nb (v128.load (i32.add (local.get $neighbors) (local.get $i))))
        (block $next
          (br_if $next (i32.and
            (local.get $skip)
            (i32.eqz (v128.any_true (v128.or (local.get $s) (local.get $nb))))))

          (local.set $dead (i8x16.eq (local.get $s) (v128.const i64x2 0 0)))
          (local.set $live (i8x16.eq (local.get $s) (local.get $ones)))
          (local.set $born (v128.and (local.get $dead)
            (call $lookup (local.get $birthLo) (local.get $birthHi) (local.get $nb))))
          (local.set $died (v128.andnot (local.get $live)
            (call $lookup (local.get $surviveLo) (local.get $surviveHi) (local.get $nb))))

          ;; En decaimiento: s + 1, o 0 al llegar a `states`
          (local.set $next (i8x16.add (local.get $s) (local.get $ones)))
          (local.set $out (v128.andnot
            (v128.andnot (local.get $next) (i8x16.eq (local.get $next) (local.get $vStates)))
            (v128.or (local.get $dead) (local.get $live))))
          ;; Nacidas y sobrevivientes: 1. Las que mueren: dieTo
          (local.set $out (v128.or (local.get $out) (v128.and (local.get $ones)
            (v128.or (local.get $born) (v128.andnot (local.get $live) (local.get $died))))))
          (local.set $out (v128.or (local.get $out)
            (v128.and (local.get $died) (local.get $vDieTo))))
          (v128.store (i32.add (local.get $state) (local.get $i)) (local.get $out))

          ;; Población: las que dejaron de estar en 0 menos las que llegaron
          (local.set $pop (i32.add (local.get $pop) (i32.sub
            (i32.popcnt (i8x16.bitmask (local.get $dead)))
            (i32.popcnt (i8x16.bitmask (i8x16.eq (local.get $out) (v128.const i64x2 0 0)))))))

          (local.set $m (i8x16.bitmask (local.get $born)))
          (block $bornDone
            (loop $bornBits
              (br_if $bornDone (i32.eqz (local.get $m)))
              (i32.store (local.get $bornPtr) (i32.add (local.get $i) (i32.ctz (local.get $m))))
              (local.set $bornPtr (i32.add (local.get $bornPtr) (i32.const 4)))
              (local.set $m (i32.and (local.get $m) (i32.sub (local.get $m) (i32.const 1))))
              (br $bornBits)))

          (local.set $m (i8x16.bitmask (local.get $died)))
          (block $diedDone
            (loop $diedBits
              (br_if $diedDone (i32.eqz (local.get $m)))
              (local.set $diedPtr (i32.sub (local.get $diedPtr) (i32.const 4)))
              (i32.store (local.get $diedPtr) (i32.add (local.get $i) (i32.ctz (local.get $m))))
              (local.set $m (i32.and (local.get $m) (i32.sub (local.get $m) (i32.const 1))))
              (br $diedBits))))
        (local.set $i (i32.add (local.get $i) (i32.const 16)))
        (br $blocks)))

    (i32.store (i32.const 64) (i32.shr_u (i32.sub (local.get $diedPtr) (local.get $changes)) (i32.const 2)))
    (i32.store (i32.const 68) (local.get $pop))
    (i32.shr_u (i32.sub (local.get $bornPtr) (local.get $changes)) (i32.const 2)))

  ;; Suma `row` a los conteos de 3 celdas seguidas en x (un byte cada una; el cuarto no cambia)
  (func $addRow (param $p i32) (param $row i32)
    (i32.store (local.get $p) (i32.add (i32.load (local.get $p)) (local.get $row))))

  ;; Suma a los vecinos de las `count` celdas de `list`, solo las interiores. Las de las
  ;; caras quedan al principio de la lista para el host, que resuelve los bordes; devuelve
  ;; cuántas son.
  ;; El cubo de 3×3×3 se suma por filas en x: center (la de la celda), face (las 4 que
  ;; comparten cara con ella) y edge (las otras 4). Cada una es ±0x010101 con 0 en las que no
  ;; son vecinas; ningún conteo baja de 0 ni pasa de 26, así que no hay acarreo entre bytes.
  (func (export "spread")
        (param $neighbors i32) (param $list i32) (param $count i32) (param $sx i32) (param $sy i32)
        (param $sz i32) (param $center i32) (param $face i32) (param $edge i32)
        (result i32)
    (local $ptr i32) (local $end i32) (local $out i32) (local $i i32) (local $r i32)
    (local $z i32) (local $sxy i32) (local $p i32)
    (local.set $ptr (local.get $list))
    (local.set $out (local.get $list))
    (local.set $end (i32.add (local.get $list) (i32.shl (local.get $count) (i32.const 2))))
    (local.set $sxy (i32.mul (local.get $sx) (local.get $sy)))
    (block $done
      (loop $cells
        (br_if $done (i32.ge_u (local.get $ptr) (local.get $end)))
        (local.set $i (i32.load (local.get $ptr)))
        (local.set $r (i32.div_u (local.get $i) (local.get $sx)))
        (local.set $z (i32.div_u (local.get $r) (local.get $sy)))
        ;; Interior: 0 < c < lado − 1 en cada eje, o sea c − 1 < lado − 2 sin signo
        (if (i32.and (i32.and
              (i32.lt_u
                (i32.sub (i32.sub (local.get $i) (i32.mul (local.get $r) (local.get $sx))) (i32.const 1))
                (i32.sub (local.get $sx) (i32.const 2)))
              (i32.lt_u
                (i32.sub (i32.sub (local.get $r) (i32.mul (local.get $z) (local.get $sy))) (i32.const 1))
                (i32.sub (local.get $sy) (i32.const 2))))
              (i32.lt_u (i32.sub (local.get $z) (i32.const 1)) (i32.sub (local.get $sz) (i32.const 2))))
          (then
            (local.set $p (i32.sub (i32.sub (i32.add (local.get $neighbors) (local.get $i))
              (i32.const 1)) (local.get $sxy)))
            (call $addRow (i32.sub (local.get $p) (local.get $sx)) (local.get $edge))
            (call $addRow (local.get $p) (local.get $face))
            (call $addRow (i32.add (local.get $p) (local.get $sx)) (local.get $edge))
            (local.set $p (i32.add (local.get $p) (local.get $sxy)))
            (call $addRow (i32.sub (local.get $p) (local.get $sx)) (local.get $face))
            (call $addRow (local.get $p) (local.get $center))
            (call $addRow (i32.add (local.get $p) (local.get $sx)) (local.get $face))
            (local.set $p (i32.add (local.get $p) (local.get $sxy)))
            (call $addRow (i32.sub (local.get $p) (local.get $sx)) (local.get $edge))
            (call $addRow (local.get $p) (local.get $face))
            (call $addRow (i32.add (local.get $p) (local.get $sx)) (local.get $edge)))
          (else
            (i32.store (local.get $out) (local.get $i))
            (local.set $out (i32.add (local.get $out) (i32.const 4)))))
        (local.set $ptr (i32.add (local.get $ptr) (i32.const 4)))
        (br $cells)))
    (i32.shr_u (i32.sub (local.get $out) (local.get $list)) (i32.const 2))))
