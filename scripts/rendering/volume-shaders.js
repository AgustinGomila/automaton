/**
 * volume-shaders.js — Shaders de fragmentos del modo 3D, uno por tipo de celda.
 *
 * Los cubos y las pirámides recorren el volumen cubo a cubo con DDA; los dodecaedros, de
 * celda en celda. Comparten uniforms, color, luz, borde
 * y caja (COMMON); cada uno define qué hay dentro de un cubo y quiénes son sus vecinos.
 */

import {Cell3D} from '../config/rules3d.js';

const COMMON = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler3D;

in vec2 vNdc;
out vec4 outColor;

uniform usampler3D uState;
uniform usampler3D uPrev;        // estado de la subida anterior (actividad)
uniform sampler2D uPalette;      // 256×1: rgb = color por estado, a = brillo por estado
uniform ivec3 uSize;
uniform ivec3 uBox;             // parte visible: el corte la acorta en x
uniform vec3 uCamPos;
uniform vec3 uFwd;
uniform vec3 uRight;
uniform vec3 uUp;
uniform float uTanHalf;
uniform float uAspect;
uniform float uPixelAngle;       // radianes por píxel (vertical)
uniform int uScheme;             // 0 estado, 1 distancia al centro, 2 vecinos
uniform vec3 uColorAlive;
uniform vec3 uColorBorn;
uniform vec3 uColorDying;
uniform bool uBornOn;            // colorear las celdas que nacieron
uniform bool uDiedOn;            // mostrar las que murieron (C = 2: no dejan estado)
uniform float uMaxNeighbors;
uniform bool uMoore;
uniform bool uWrap;              // bordes toroidales (si no, fuera del volumen está muerto)
uniform float uOcclusion;
uniform float uBorder;           // 0 = sin borde de cubo
uniform vec3 uSunDir;            // sol y cielo: fijos en la escena, no en el volumen
uniform vec3 uSkyDir;
uniform vec3 uBg;

// Cuánto cae el punto sobre una arista de la caja (dos caras a la vez)
float edgeAmount(vec3 p, float fw) {
    vec3 d = min(abs(p), abs(p - vec3(uBox)));
    vec3 near = 1.0 - smoothstep(vec3(0.0), vec3(max(fw * 1.2, 0.02)), d);
    return clamp(near.x * near.y + near.y * near.z + near.x * near.z, 0.0, 1.0);
}

// Color propio de la celda: kind 1 nacida, 2 recién muerta; center desde el centro del volumen
vec3 cellColor(int kind, uint s, vec3 center, float nb) {
    if (kind == 1) return uColorBorn;
    if (kind == 2) return uColorDying;
    vec4 pal = texelFetch(uPalette, ivec2(int(s), 0), 0);
    if (uScheme == 0) return pal.rgb;
    if (uScheme == 1) {
        float dist = clamp(length(center) / (0.5 * float(max(uSize.x, max(uSize.y, uSize.z)))), 0.0, 1.0);
        return mix(uColorAlive, uColorDying, dist) * pal.a;
    }
    return mix(uColorAlive, uColorDying, nb / uMaxNeighbors) * pal.a;
}

// Cuánto oscurece el borde de la celda: e = distancia a la arista, width = su ancho
float borderAmount(float e, float width, float tHit) {
    float fw = tHit * uPixelAngle;
    float line = 1.0 - smoothstep(width, width + fw, e);
    return line * (1.0 - smoothstep(0.12, 0.35, fw));   // sin moiré en celdas chicas
}

// Luz, oclusión, borde y profundidad de una celda impactada
vec3 shadeCell(vec3 base, vec3 n, float nb, float border, float depth, float entryEdge) {
    float sun = max(dot(n, uSunDir), 0.0);
    float sky = 0.5 + 0.5 * dot(n, uSkyDir);
    float light = 0.30 + 0.22 * sky + 0.62 * sun;
    float ao = 1.0 - uOcclusion * nb / uMaxNeighbors;
    vec3 col = base * light * ao;
    col *= 1.0 - 0.45 * border;
    // Profundidad: lo más lejano se acerca levemente al fondo
    col = mix(col, uBg, 0.25 * clamp(depth / float(max(uSize.x, max(uSize.y, uSize.z))), 0.0, 1.0));
    // Arista delantera de la caja sobre las celdas: tenue, para no cortar el cuerpo
    return mix(col, vec3(0.75), 0.18 * entryEdge);
}

// Sin celdas: el interior de la caja apenas más claro que el fondo, y sus aristas
vec3 emptyBox(vec3 exitPoint, float tFar, float entryEdge) {
    vec3 col = mix(uBg, vec3(1.0), 0.025);
    float exitEdge = edgeAmount(exitPoint, tFar * uPixelAngle);
    return mix(col, vec3(0.55), 0.5 * max(entryEdge, exitEdge * 0.6));
}
`;

/** Cúbica: la celda es el cubo entero; el byte es su estado. */
const CUBE = `
// Vecinos vivos de v con los bordes del motor (toroidales o cerrados)
float aliveNeighbors(ivec3 v) {
    int c = 0;
    for (int dz = -1; dz <= 1; dz++)
    for (int dy = -1; dy <= 1; dy++)
    for (int dx = -1; dx <= 1; dx++) {
        int m = abs(dx) + abs(dy) + abs(dz);
        if (m == 0 || (!uMoore && m != 1)) continue;
        ivec3 q = v + ivec3(dx, dy, dz);
        if (uWrap) q = (q + uSize) % uSize;
        else if (any(lessThan(q, ivec3(0))) || any(greaterThanEqual(q, uSize))) continue;
        if (texelFetch(uState, q, 0).r == 1u) c++;
    }
    return float(c);
}

void main() {
    vec3 rd = normalize(uFwd + vNdc.x * uAspect * uTanHalf * uRight + vNdc.y * uTanHalf * uUp);
    // Sin componentes nulas: 1/0 no está definido en GLSL ES
    rd = mix(rd, vec3(1e-6), lessThan(abs(rd), vec3(1e-6)));
    vec3 inv = 1.0 / rd;
    vec3 ro = uCamPos;
    vec3 size = vec3(uBox);

    vec3 t0 = -ro * inv;
    vec3 t1 = (size - ro) * inv;
    vec3 tmin = min(t0, t1);
    vec3 tmax = max(t0, t1);
    float tNear = max(max(tmin.x, tmin.y), tmin.z);
    float tFar = min(min(tmax.x, tmax.y), tmax.z);

    if (tFar <= max(tNear, 0.0)) {
        outColor = vec4(uBg, 1.0);
        return;
    }

    float tStart = max(tNear, 0.0);
    int axis = -1;
    if (tNear > 0.0) axis = tNear == tmin.x ? 0 : (tNear == tmin.y ? 1 : 2);

    vec3 p = ro + rd * tStart;
    float entryEdge = tNear > 0.0 ? edgeAmount(p, tStart * uPixelAngle) : 0.0;

    ivec3 v = clamp(ivec3(floor(p + rd * 1e-4)), ivec3(0), uBox - 1);
    ivec3 stp = ivec3(sign(rd));
    vec3 tDelta = abs(inv);
    vec3 tMaxV = (vec3(v) + max(vec3(stp), 0.0) - ro) * inv;
    float tHit = tStart;
    int maxSteps = uBox.x + uBox.y + uBox.z;

    for (int i = 0; i < maxSteps; i++) {
        uint s = texelFetch(uState, v, 0).r;
        int kind = 0;   // 1 nacida, 2 recién muerta
        if (s == 0u) {
            if (uDiedOn && texelFetch(uPrev, v, 0).r == 1u) kind = 2;
        } else if (s == 1u && uBornOn && texelFetch(uPrev, v, 0).r == 0u) {
            kind = 1;
        }

        if (s != 0u || kind == 2) {
            vec3 n = axis < 0 ? -rd : vec3(0.0);
            if (axis == 0) n.x = -float(stp.x);
            else if (axis == 1) n.y = -float(stp.y);
            else if (axis == 2) n.z = -float(stp.z);

            float nb = aliveNeighbors(v);
            float border = 0.0;
            if (uBorder > 0.0 && axis >= 0) {
                vec3 h = ro + rd * tHit - vec3(v);
                vec3 e3 = min(h, 1.0 - h);
                if (axis == 0) e3.x = 1.0; else if (axis == 1) e3.y = 1.0; else e3.z = 1.0;
                border = borderAmount(min(e3.x, min(e3.y, e3.z)), uBorder, tHit);
            }
            vec3 base = cellColor(kind, s, vec3(v) + 0.5 - vec3(uSize) * 0.5, nb);
            outColor = vec4(shadeCell(base, n, nb, border, tHit - tStart, entryEdge), 1.0);
            return;
        }
        if (tMaxV.x < tMaxV.y && tMaxV.x < tMaxV.z) {
            v.x += stp.x; tHit = tMaxV.x; tMaxV.x += tDelta.x; axis = 0;
        } else if (tMaxV.y < tMaxV.z) {
            v.y += stp.y; tHit = tMaxV.y; tMaxV.y += tDelta.y; axis = 1;
        } else {
            v.z += stp.z; tHit = tMaxV.z; tMaxV.z += tDelta.z; axis = 2;
        }
        if (any(lessThan(v, ivec3(0))) || any(greaterThanEqual(v, uBox))) break;
    }

    outColor = vec4(emptyBox(ro + rd * tFar, tFar, entryEdge), 1.0);
}`;

/**
 * Piramidal: el byte trae 6 pirámides (bit d: base hacia +x, −x, +y, −y, +z, −z). Dentro
 * de un cubo con alguna viva, el rayo se parte en los planos diagonales que las separan.
 */
const PYRAMID = `
// Pirámide del cubo que contiene a q (coordenadas desde el centro del cubo)
int pyramidAt(vec3 q) {
    vec3 a = abs(q);
    if (a.x >= a.y && a.x >= a.z) return q.x > 0.0 ? 0 : 1;
    if (a.y >= a.z) return q.y > 0.0 ? 2 : 3;
    return q.z > 0.0 ? 4 : 5;
}

// Vecinas vivas de la pirámide d: las de su cubo menos la opuesta, y la de su base
float aliveNeighbors(ivec3 v, int d, uint s) {
    int c = 0;
    for (int k = 0; k < 6; k++) if ((k >> 1) != (d >> 1)) c += int(s >> k & 1u);
    ivec3 q = v;
    q[d >> 1] += (d & 1) == 0 ? 1 : -1;
    if (uWrap) q = (q + uSize) % uSize;
    if (all(greaterThanEqual(q, ivec3(0))) && all(lessThan(q, uSize))) {
        c += int(texelFetch(uState, q, 0).r >> (d ^ 1) & 1u);
    }
    return float(c);
}

void main() {
    vec3 rd = normalize(uFwd + vNdc.x * uAspect * uTanHalf * uRight + vNdc.y * uTanHalf * uUp);
    // Un desvío distinto por eje: sin 1/0 ni rayos paralelos a los planos diagonales
    rd = mix(rd, vec3(1e-6, 2e-6, 3e-6), lessThan(abs(rd), vec3(1e-6)));
    vec3 inv = 1.0 / rd;
    vec3 ro = uCamPos;

    vec3 t0 = -ro * inv;
    vec3 t1 = (vec3(uBox) - ro) * inv;
    vec3 tmin = min(t0, t1);
    vec3 tmax = max(t0, t1);
    float tNear = max(max(tmin.x, tmin.y), tmin.z);
    float tFar = min(min(tmax.x, tmax.y), tmax.z);
    if (tFar <= max(tNear, 0.0)) {
        outColor = vec4(uBg, 1.0);
        return;
    }

    float tStart = max(tNear, 0.0);
    float t = tStart;
    ivec3 stp = ivec3(sign(rd));
    vec3 n = -rd;
    float entryEdge = 0.0;
    if (tNear > 0.0) {
        n = vec3(0.0);
        int axis = tNear == tmin.x ? 0 : (tNear == tmin.y ? 1 : 2);
        n[axis] = -float(stp[axis]);
        entryEdge = edgeAmount(ro + rd * t, t * uPixelAngle);
    }
    ivec3 v = clamp(ivec3(floor(ro + rd * (t + 1e-4))), ivec3(0), uBox - 1);
    vec3 tDelta = abs(inv);
    vec3 tMaxV = (vec3(v) + max(vec3(stp), 0.0) - ro) * inv;

    // Planos diagonales a = b y a = -b de cada par de ejes (xy, yz, zx)
    vec3 invMinus = 1.0 / (rd - rd.yzx);
    vec3 invPlus = 1.0 / (rd + rd.yzx);
    int maxSteps = uBox.x + uBox.y + uBox.z;

    for (int i = 0; i < maxSteps; i++) {
        float tOut = min(tMaxV.x, min(tMaxV.y, tMaxV.z));
        uint s = texelFetch(uState, v, 0).r;
        uint prev = uBornOn || uDiedOn ? texelFetch(uPrev, v, 0).r : s;
        uint visible = uDiedOn ? s | prev : s;
        if (visible != 0u) {
            vec3 o = ro - vec3(v) - 0.5;
            vec3 tm = (o.yzx - o) * invMinus;
            vec3 tp = -(o + o.yzx) * invPlus;
            bool onCube = true;   // el rayo está en una cara del cubo, no en una interior
            // Los 6 planos parten el tramo dentro del cubo en 7 partes como mucho
            for (int k = 0; k < 7; k++) {
                float tNext = tOut;
                vec3 plane = vec3(0.0);
                for (int a = 0; a < 3; a++) {
                    int b = (a + 1) % 3;
                    if (tm[a] > t + 1e-5 && tm[a] < tNext) {
                        tNext = tm[a]; plane = vec3(0.0); plane[a] = 1.0; plane[b] = -1.0;
                    }
                    if (tp[a] > t + 1e-5 && tp[a] < tNext) {
                        tNext = tp[a]; plane = vec3(0.0); plane[a] = 1.0; plane[b] = 1.0;
                    }
                }
                int d = pyramidAt(o + rd * 0.5 * (t + tNext));
                if ((visible >> d & 1u) == 1u) {
                    uint alive = s >> d & 1u;
                    int kind = alive == 0u ? 2 : (uBornOn && (prev >> d & 1u) == 0u ? 1 : 0);
                    float nb = aliveNeighbors(v, d, s);
                    float border = 0.0;
                    if (uBorder > 0.0) {
                        vec3 h = abs(o + rd * t);
                        float hi = max(h.x, max(h.y, h.z));
                        float lo = min(h.x, min(h.y, h.z));
                        float mid = h.x + h.y + h.z - hi - lo;
                        // Base: hasta su contorno. Cara lateral: base y las dos aristas a la punta
                        float e = onCube ? 0.5 - mid : min(0.5 - hi, hi - lo);
                        border = borderAmount(e, 0.4 * uBorder, t);
                    }
                    vec3 center = vec3(v) + 0.5 - vec3(uSize) * 0.5;
                    center[d >> 1] += (d & 1) == 0 ? 0.375 : -0.375;
                    vec3 base = cellColor(kind, alive, center, nb);
                    outColor = vec4(shadeCell(base, n, nb, border, t - tStart, entryEdge), 1.0);
                    return;
                }
                if (tNext >= tOut) break;
                t = tNext;
                onCube = false;
                n = normalize(plane) * (dot(plane, rd) > 0.0 ? -1.0 : 1.0);
            }
        }
        t = tOut;
        int axis = tMaxV.x < tMaxV.y && tMaxV.x < tMaxV.z ? 0 : (tMaxV.y < tMaxV.z ? 1 : 2);
        v[axis] += stp[axis];
        tMaxV[axis] += tDelta[axis];
        n = vec3(0.0);
        n[axis] = -float(stp[axis]);
        if (any(lessThan(v, ivec3(0))) || any(greaterThanEqual(v, uBox))) break;
    }
    outColor = vec4(emptyBox(ro + rd * tFar, tFar, entryEdge), 1.0);
}`;

/**
 * Dodecaedro rómbico: la celda es la región |a|+|b| ≤ 1 alrededor de su centro para cada
 * par de ejes, 12 caras en 6 pares de planos paralelos. En lugar de cubo a cubo, el rayo
 * sale de cada celda por el plano más cercano y entra en la vecina de esa cara.
 */
const RHOMBIC = `
bool inside(ivec3 v) { return all(greaterThanEqual(v, ivec3(0))) && all(lessThan(v, uSize)); }

float aliveNeighbors(ivec3 v) {
    int c = 0;
    for (int k = 0; k < 12; k++) {
        ivec3 q = v;
        int a = k >> 2, b = (a + 1) % 3;
        q[a] += (k & 1) * 2 - 1;
        q[b] += (k & 2) - 1;
        if (uWrap) q = (q + uSize) % uSize;
        else if (!inside(q)) continue;
        if (texelFetch(uState, q, 0).r == 1u) c++;
    }
    return float(c);
}

// Celda que contiene a p (centros en los puntos enteros de suma par): se redondea y, si
// la suma dio impar, se corrige el eje con más error
ivec3 cellAt(vec3 p) {
    vec3 r = floor(p + 0.5);
    vec3 e = p - r;
    ivec3 v = ivec3(r);
    if (((v.x + v.y + v.z) & 1) != 0) {
        vec3 a = abs(e);
        int k = a.x >= a.y && a.x >= a.z ? 0 : (a.y >= a.z ? 1 : 2);
        v[k] += e[k] >= 0.0 ? 1 : -1;
    }
    return v;
}

void main() {
    vec3 rd = normalize(uFwd + vNdc.x * uAspect * uTanHalf * uRight + vNdc.y * uTanHalf * uUp);
    // Un desvío distinto por eje: sin 1/0 ni rayos paralelos a las caras
    rd = mix(rd, vec3(1e-6, 2e-6, 3e-6), lessThan(abs(rd), vec3(1e-6)));
    vec3 inv = 1.0 / rd;
    vec3 ro = uCamPos;
    vec3 t0 = -ro * inv;
    vec3 t1 = (vec3(uBox) - ro) * inv;
    vec3 tmin = min(t0, t1);
    vec3 tmax = max(t0, t1);
    float tNear = max(max(tmin.x, tmin.y), tmin.z);
    float tFar = min(min(tmax.x, tmax.y), tmax.z);
    if (tFar <= max(tNear, 0.0)) {
        outColor = vec4(uBg, 1.0);
        return;
    }
    float tStart = max(tNear, 0.0);
    float t = tStart;
    vec3 n = -rd;
    float entryEdge = 0.0;
    bool onFace = false;   // false: corte plano de la caja (o cámara adentro)
    if (tNear > 0.0) {
        n = vec3(0.0);
        int axis = tNear == tmin.x ? 0 : (tNear == tmin.y ? 1 : 2);
        n[axis] = -sign(rd[axis]);
        entryEdge = edgeAmount(ro + rd * t, t * uPixelAngle);
    }
    vec3 o0 = ro - 0.5;   // el centro de la celda v está en v + 0.5
    ivec3 v = cellAt(o0 + rd * (t + 1e-4));

    // Planos a+b = ±1 y a−b = ±1 de cada par de ejes (xy, yz, zx)
    vec3 da = rd + rd.yzx, db = rd - rd.yzx;
    da = mix(da, vec3(1e-7), lessThan(abs(da), vec3(1e-7)));
    db = mix(db, vec3(1e-7), lessThan(abs(db), vec3(1e-7)));
    vec3 ia = 1.0 / da, ib = 1.0 / db, sa = sign(da), sb = sign(db);
    int maxSteps = 2 * (uBox.x + uBox.y + uBox.z);

    for (int i = 0; i < maxSteps; i++) {
        vec3 o = o0 - vec3(v);
        if (inside(v)) {
            uint s = texelFetch(uState, v, 0).r;
            int kind = 0;
            if (s == 0u) {
                if (uDiedOn && texelFetch(uPrev, v, 0).r == 1u) kind = 2;
            } else if (s == 1u && uBornOn && texelFetch(uPrev, v, 0).r == 0u) kind = 1;
            if (s != 0u || kind == 2) {
                float nb = aliveNeighbors(v);
                float border = 0.0;
                if (uBorder > 0.0) {
                    vec3 h = o + rd * t;
                    vec3 fa = abs(h + h.yzx), fb = abs(h - h.yzx);
                    // Los dos planos más cercanos al punto: el primero es la cara en la que está
                    float m1 = 0.0, m2 = 0.0;
                    for (int k = 0; k < 3; k++) {
                        if (fa[k] > m1) { m2 = m1; m1 = fa[k]; } else m2 = max(m2, fa[k]);
                        if (fb[k] > m1) { m2 = m1; m1 = fb[k]; } else m2 = max(m2, fb[k]);
                    }
                    border = borderAmount((1.0 - (onFace ? m2 : m1)) * 0.7071, 0.8 * uBorder, t);
                }
                vec3 base = cellColor(kind, s, vec3(v) + 0.5 - vec3(uSize) * 0.5, nb);
                outColor = vec4(shadeCell(base, n, nb, border, t - tStart, entryEdge), 1.0);
                return;
            }
        }
        vec3 ta = (sa - o - o.yzx) * ia, tb = (sb - o + o.yzx) * ib;
        int j = 0;
        float best = ta.x;
        bool sum = true;
        if (ta.y < best) { best = ta.y; j = 1; }
        if (ta.z < best) { best = ta.z; j = 2; }
        for (int k = 0; k < 3; k++) if (tb[k] < best) { best = tb[k]; j = k; sum = false; }
        if (best >= tFar) break;
        t = max(t, best);
        ivec3 go = ivec3(0);
        int s1 = int(sum ? sa[j] : sb[j]);
        go[j] = s1;
        go[(j + 1) % 3] = sum ? s1 : -s1;
        v += go;
        n = -vec3(go) * 0.70710678;
        onFace = true;
    }
    outColor = vec4(emptyBox(ro + rd * tFar, tFar, entryEdge), 1.0);
}`;

export const VOLUME_FRAGMENT_SHADERS = Object.freeze({
    [Cell3D.CUBE]: COMMON + CUBE,
    [Cell3D.PYRAMID]: COMMON + PYRAMID,
    [Cell3D.RHOMBIC]: COMMON + RHOMBIC,
});
