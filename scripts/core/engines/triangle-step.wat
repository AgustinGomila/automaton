;; Paso de Triangle (ETA) con SIMD: 16 triángulos por iteración.
;; Misma regla y mismo orden de celdas cambiadas que TriangleEngine._applyRule (JS).
;; Host: triangle-step-wasm.js (binario embebido en base64).
;;
;; Layout (lo arma el host): columnas de `stride` bytes, múltiplo de 16 y ≥ h + 2;
;; la columna q empieza en base + q·stride y sus h celdas son los primeros h bytes.
;; Se leen bytes en [base−16, base + w·stride + 16): el host reserva 16 bytes antes
;; y después de cada grid. Los bytes base+q·stride−1 (fila −1, cola de la columna
;; anterior) y base+q·stride+h (fila h) son el padding vertical, que el paso escribe
;; en src antes de cada columna (vecino con wrap o 0): así el borde no necesita ramas.
;; Los bytes de [h, stride) son basura: se calculan pero se descartan con la máscara
;; de la última iteración.
;;
;; Compilar: wat2wasm --enable-simd triangle-step.wat -o triangle-step.wasm
(module
  (import "env" "memory" (memory 1))

  ;; tbl: 16 bytes, entradas 0..7 = regla[estado·4 + suma], 8..15 = 0
  ;; out: Uint32 por celda cambiada, (q << 16) | r
  ;; devuelve la cantidad de celdas cambiadas
  (func (export "step")
        (param $src i32) (param $dst i32) (param $zero i32) (param $out i32)
        (param $w i32) (param $h i32) (param $stride i32) (param $wrap i32) (param $tbl i32)
        (result i32)
    (local $q i32) (local $c i32) (local $l i32) (local $rt i32) (local $d i32)
    (local $r i32) (local $n i32) (local $bits i32) (local $packed i32) (local $rem i32)
    (local $table v128) (local $mask v128) (local $cur v128) (local $next v128)

    (local.set $table (v128.load (local.get $tbl)))
    (local.set $n (i32.const 0))
    (local.set $q (i32.const 0))

    (block $qdone
      (loop $qloop
        (br_if $qdone (i32.ge_u (local.get $q) (local.get $w)))

        (local.set $c (i32.add (local.get $src) (i32.mul (local.get $q) (local.get $stride))))
        (local.set $d (i32.add (local.get $dst) (i32.mul (local.get $q) (local.get $stride))))

        ;; columnas vecinas: con wrap se envuelven, sin wrap la columna cero
        (local.set $l
          (if (result i32) (i32.gt_u (local.get $q) (i32.const 0))
            (then (i32.sub (local.get $c) (local.get $stride)))
            (else (if (result i32) (local.get $wrap)
              (then (i32.add (local.get $src)
                      (i32.mul (i32.sub (local.get $w) (i32.const 1)) (local.get $stride))))
              (else (local.get $zero))))))
        (local.set $rt
          (if (result i32) (i32.lt_u (local.get $q) (i32.sub (local.get $w) (i32.const 1)))
            (then (i32.add (local.get $c) (local.get $stride)))
            (else (if (result i32) (local.get $wrap)
              (then (local.get $src))
              (else (local.get $zero))))))

        ;; padding vertical: fila −1 = fila h−1, fila h = fila 0 (con wrap)
        (i32.store8 (i32.sub (local.get $c) (i32.const 1))
          (if (result i32) (local.get $wrap)
            (then (i32.load8_u (i32.add (local.get $c) (i32.sub (local.get $h) (i32.const 1)))))
            (else (i32.const 0))))
        (i32.store8 (i32.add (local.get $c) (local.get $h))
          (if (result i32) (local.get $wrap)
            (then (i32.load8_u (local.get $c)))
            (else (i32.const 0))))

        ;; △ si q+r es par: vecino de abajo (r+1); ▽: el de arriba (r−1).
        ;; El bloque empieza en r múltiplo de 16 → la paridad de r es la del carril.
        (local.set $mask
          (if (result v128) (i32.and (local.get $q) (i32.const 1))
            (then (v128.const i8x16 0 -1 0 -1 0 -1 0 -1 0 -1 0 -1 0 -1 0 -1))
            (else (v128.const i8x16 -1 0 -1 0 -1 0 -1 0 -1 0 -1 0 -1 0 -1 0))))

        (local.set $packed (i32.shl (local.get $q) (i32.const 16)))
        (local.set $r (i32.const 0))

        (block $rdone
          (loop $rloop
            (br_if $rdone (i32.ge_u (local.get $r) (local.get $h)))

            (local.set $cur (v128.load (i32.add (local.get $c) (local.get $r))))
            (local.set $next
              (i8x16.swizzle
                (local.get $table)
                (i8x16.add
                  (i8x16.shl (local.get $cur) (i32.const 2))
                  (i8x16.add
                    (i8x16.add
                      (v128.load (i32.add (local.get $l) (local.get $r)))
                      (v128.load (i32.add (local.get $rt) (local.get $r))))
                    (v128.bitselect
                      (v128.load (i32.add (i32.add (local.get $c) (local.get $r)) (i32.const 1)))
                      (v128.load (i32.sub (i32.add (local.get $c) (local.get $r)) (i32.const 1)))
                      (local.get $mask))))))
            (v128.store (i32.add (local.get $d) (local.get $r)) (local.get $next))

            ;; carriles cambiados (los estados son 0/1: el xor desplazado al bit 7)
            (local.set $bits
              (i8x16.bitmask (i8x16.shl (v128.xor (local.get $next) (local.get $cur)) (i32.const 7))))
            (local.set $rem (i32.sub (local.get $h) (local.get $r)))
            (if (i32.lt_u (local.get $rem) (i32.const 16))
              (then (local.set $bits
                (i32.and (local.get $bits)
                  (i32.sub (i32.shl (i32.const 1) (local.get $rem)) (i32.const 1))))))

            (block $bdone
              (loop $bloop
                (br_if $bdone (i32.eqz (local.get $bits)))
                (i32.store
                  (i32.add (local.get $out) (i32.shl (local.get $n) (i32.const 2)))
                  (i32.or (local.get $packed)
                    (i32.add (local.get $r) (i32.ctz (local.get $bits)))))
                (local.set $n (i32.add (local.get $n) (i32.const 1)))
                (local.set $bits
                  (i32.and (local.get $bits) (i32.sub (local.get $bits) (i32.const 1))))
                (br $bloop)))

            (local.set $r (i32.add (local.get $r) (i32.const 16)))
            (br $rloop)))

        (local.set $q (i32.add (local.get $q) (i32.const 1)))
        (br $qloop)))

    (local.get $n))
)
