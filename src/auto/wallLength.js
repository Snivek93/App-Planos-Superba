/* Metros lineales de paredes a partir de la máscara de paredes (una imagen donde cada píxel dice qué pared es).
   Se adelgaza cada pared hasta su eje (un píxel de ancho), se quitan las ramitas que deja el adelgazamiento en
   las esquinas y se mide el largo del eje. Como el eje termina a medio espesor del extremo de la pared, a cada
   punta suelta se le suma medio espesor. Sin pantalla: se puede probar aparte. */

const SQ2 = Math.SQRT2;

/* Adelgazamiento de Zhang-Suen. b: 0/1 de W×H con el borde en 0. Cambia b. */
export function thin(b, W, H) {
  let act = [];
  for (let i = 0; i < b.length; i++) if (b[i]) act.push(i);
  const del = [];
  for (let it = 0; it < 500; it++) {
    let changed = false;
    for (let step = 0; step < 2; step++) {
      del.length = 0;
      for (const i of act) {
        if (!b[i]) continue;
        const p2 = b[i-W], p3 = b[i-W+1], p4 = b[i+1], p5 = b[i+W+1], p6 = b[i+W], p7 = b[i+W-1], p8 = b[i-1], p9 = b[i-W-1];
        const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
        if (B < 2 || B > 6) continue;
        const A = (!p2 && p3) + (!p3 && p4) + (!p4 && p5) + (!p5 && p6) + (!p6 && p7) + (!p7 && p8) + (!p8 && p9) + (!p9 && p2);
        if (A !== 1) continue;
        if (step === 0 ? (p2 && p4 && p6) || (p4 && p6 && p8) : (p2 && p4 && p8) || (p2 && p6 && p8)) continue;
        del.push(i);
      }
      for (const i of del) b[i] = 0;
      if (del.length) changed = true;
    }
    if (!changed) break;
    act = act.filter(i => b[i]);
  }
  return b;
}

/* grupos de vecinos (0→1 alrededor del píxel): 1 = punta, 2 = tramo, 3 o más = cruce */
function groups(b, i, W) {
  const n = [b[i-W], b[i-W+1], b[i+1], b[i+W+1], b[i+W], b[i+W-1], b[i-1], b[i-W-1]];
  let g = 0; for (let q = 0; q < 8; q++) if (n[q] && !n[(q + 7) % 8]) g++;
  if (!g && n.some(v => v)) g = 1;
  return g;
}
const NB = W => [-W, -W+1, 1, W+1, W, W-1, -1, -W-1];

/* Quita las ramitas cortas (menos de maxLen píxeles) que salen de un cruce y terminan en punta. */
export function prune(b, W, H, maxLen) {
  const off = NB(W);
  for (let pass = 0; pass < 2; pass++) {
    let removed = 0;
    for (let i = W; i < b.length - W; i++) {
      if (!b[i] || groups(b, i, W) !== 1) continue;
      const path = [i], seen = new Set(path); let cur = i, len = 0, hit = false;
      while (len <= maxLen) {
        let next = -1, nd = 0;
        for (let q = 0; q < 8; q++) { const j = cur + off[q]; if (b[j] && !seen.has(j)) { if (next < 0 || (q % 2 === 0 && nd)) { next = j; nd = q % 2; } } }
        if (next < 0) break;
        len += nd ? SQ2 : 1;
        if (groups(b, next, W) >= 3) { hit = true; break; }
        path.push(next); seen.add(next); cur = next;
      }
      if (hit && len <= maxLen) { for (const j of path) b[j] = 0; removed++; }
    }
    if (!removed) break;
  }
  return b;
}

/* Recorre el eje en tramos (de punta o cruce a punta o cruce), simplifica cada tramo a una polilínea y mide su
   largo: contar píxeles en escalera sobrestima las paredes inclinadas. Reparte el largo por etiqueta (lab: etiqueta
   de cada píxel) y por zona (zoneOf(x, y) → índice o -1). half: lo que se suma en cada punta suelta. */
export function measure(b, W, H, lab, zoneOf, half) {
  const off = NB(W), n = b.length, node = new Uint8Array(n), seen = new Uint8Array(n);
  const byLab = new Map(), byZone = new Map(), byZL = new Map(), lines = [];
  let total = 0, ends = 0;
  const add = (i, L) => {
    total += L;
    const l = lab ? lab[i] : 1; byLab.set(l, (byLab.get(l) || 0) + L);
    const z = zoneOf ? zoneOf(i % W, (i / W) | 0) : -1;
    if (zoneOf) byZone.set(z, (byZone.get(z) || 0) + L);
    const zl = z + '|' + l; byZL.set(zl, (byZL.get(zl) || 0) + L);
  };
  for (let i = W; i < n - W; i++) if (b[i]) { const g = groups(b, i, W); if (g !== 2) node[i] = g === 1 ? 1 : 2; }
  const chain = pts => {
    // Douglas-Peucker con tolerancia de 0,8 píxeles
    const P = pts.map(i => [i % W, (i / W) | 0, i]), keep = new Uint8Array(P.length); keep[0] = keep[P.length - 1] = 1;
    const st = [];
    if (P.length > 3 && Math.hypot(P[0][0] - P[P.length - 1][0], P[0][1] - P[P.length - 1][1]) < 2) {
      // tramo que vuelve a su inicio (anillo): se parte en el punto más lejano
      let far = 1, fd = -1; for (let q = 1; q < P.length - 1; q++) { const e = Math.hypot(P[q][0] - P[0][0], P[q][1] - P[0][1]); if (e > fd) { fd = e; far = q; } }
      keep[far] = 1; st.push([0, far], [far, P.length - 1]);
    } else st.push([0, P.length - 1]);
    while (st.length) {
      const [a, z] = st.pop(); if (z - a < 2) continue;
      const ax = P[a][0], ay = P[a][1], dx = P[z][0] - ax, dy = P[z][1] - ay, L = Math.hypot(dx, dy) || 1;
      let bi = -1, bd = 0.8;
      for (let q = a + 1; q < z; q++) { const e = Math.abs((P[q][0] - ax)*dy - (P[q][1] - ay)*dx)/L; if (e > bd) { bd = e; bi = q; } }
      if (bi > 0) { keep[bi] = 1; st.push([a, bi], [bi, z]); }
    }
    let prev = 0; const ln = [P[0][0], P[0][1]];
    for (let q = 1; q < P.length; q++) if (keep[q]) {
      const L = Math.hypot(P[q][0] - P[prev][0], P[q][1] - P[prev][1]);
      add(P[(prev + q) >> 1][2], L); prev = q; ln.push(P[q][0], P[q][1]);
    }
    lines.push({p: ln, l: lab ? lab[P[P.length >> 1][2]] : 1});
  };
  const walk = (start, first) => {
    const pts = [start, first]; let prev = start, cur = first;
    if (!node[first]) seen[first] = 1;
    while (!node[cur]) {
      let next = -1, diag = true;
      for (let q = 0; q < 8; q++) {
        const j = cur + off[q]; if (!b[j] || j === prev) continue;
        if (node[j] ? !(j === start && pts.length < 3) : !seen[j]) { if (next < 0 || (diag && q % 2 === 0)) { next = j; diag = q % 2 === 1; } }
      }
      if (next < 0) break;
      if (!node[next]) seen[next] = 1;
      pts.push(next); prev = cur; cur = next;
    }
    chain(pts);
  };
  for (let i = W; i < n - W; i++) {
    if (!node[i]) continue;
    if (node[i] === 1 && half) { add(i, half); ends++; }
    for (let q = 0; q < 8; q++) {
      const j = i + off[q]; if (!b[j]) continue;
      if (node[j]) {
        // dos píxeles de cruce pegados: la unión se cuenta una vez (y la diagonal solo si no hay camino recto)
        if (j < i) continue;
        if (q % 2 === 1 && (b[i + off[(q + 7) % 8]] || b[i + off[(q + 1) % 8]])) continue;
        add(i, q % 2 ? SQ2 : 1);
      } else if (!seen[j]) walk(i, j);
    }
  }
  // anillos cerrados sin puntas ni cruces
  for (let i = W; i < n - W; i++) if (b[i] && !node[i] && !seen[i]) {
    seen[i] = 1; let nx = -1;
    for (let q = 0; q < 8; q++) { const j = i + off[q]; if (b[j] && !seen[j]) { nx = j; break; } }
    if (nx < 0) continue;
    node[i] = 2; walk(i, nx); node[i] = 0;
  }
  return {total, byLab, byZone, byZL, ends, lines};
}

/* Todo junto. d: máscara (0 = nada, n = etiqueta) de W×H; k: píxeles por unidad del plano; t: espesor típico de
   pared en unidades del plano; zones: [[x0, y0, x1, y1], …] en unidades del plano (niveles de la lámina).
   Devuelve largos en unidades del plano: {total, byLab: Map, byZone: Map (-1 = fuera de los niveles),
   byZL: Map 'zona|etiqueta', ends, lines: [{l, p: Float32Array x,y…}]}. */
export function wallLength(d, W, H, k, t, zones) {
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) { const o = y*W; for (let x = 0; x < W; x++) if (d[o + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
  if (x1 < 0) return {total: 0, byLab: new Map(), byZone: new Map(), byZL: new Map(), ends: 0, lines: []};
  // recorte con un píxel de borde vacío
  const cw = x1 - x0 + 3, ch = y1 - y0 + 3, b = new Uint8Array(cw*ch), lab = new Uint8Array(cw*ch);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const v = d[y*W + x]; if (v) { const j = (y - y0 + 1)*cw + x - x0 + 1; b[j] = 1; lab[j] = v; } }
  thin(b, cw, ch);
  prune(b, cw, ch, Math.max(3, t*k*1.2));
  const zr = (zones || []).map(z => [z[0]*k - x0 + 1, z[1]*k - y0 + 1, z[2]*k - x0 + 1, z[3]*k - y0 + 1]);
  const zoneOf = zr.length ? (x, y) => { for (let q = 0; q < zr.length; q++) { const z = zr[q]; if (x >= z[0] && x <= z[2] && y >= z[1] && y <= z[3]) return q; } return -1; } : null;
  const r = measure(b, cw, ch, lab, zoneOf, t*k/2);
  const u = v => v/k, map = m => new Map([...m].map(([a, v]) => [a, u(v)]));
  // ejes medidos como polilíneas en unidades del plano (para verlos sobre el plano)
  const lines = r.lines.map(o => ({l: o.l, p: Float32Array.from(o.p, (v, i) => (v + (i % 2 ? y0 : x0) - 1 + 0.5)/k)}));
  return {total: u(r.total), byLab: map(r.byLab), byZone: map(r.byZone), byZL: map(r.byZL), ends: r.ends, lines};
}

/* espesor típico (unidades del plano) por la mediana de los tramos rectos de la máscara */
export function typicalThickness(d, W, H, k) {
  const v = [], sy = Math.max(1, Math.floor(H/500)), sx = Math.max(1, Math.floor(W/700));
  for (let y = 0; y < H; y += sy) for (let x = 0; x < W; x += sx) {
    if (!d[y*W + x]) continue;
    let a = x, b = x, c = y, e = y;
    while (a > 0 && d[y*W + a - 1] && x - a < 300) a--; while (b < W - 1 && d[y*W + b + 1] && b - x < 300) b++;
    while (c > 0 && d[(c - 1)*W + x] && y - c < 300) c--; while (e < H - 1 && d[(e + 1)*W + x] && e - y < 300) e++;
    v.push(Math.min(b - a + 1, e - c + 1));
  }
  v.sort((p, q) => p - q);
  return v.length ? v[v.length >> 1]/k : 0;
}

/* Paredes dibujadas en trazos (franja punteada, o cortada por textos y símbolos): se unen los huecos entre dos
   trazos alineados, ambos largos, si el hueco es del tamaño típico de la lámina. Los huecos de otro tamaño
   (puertas, separación entre paredes paralelas) no se tocan. Cambia d. Devuelve el hueco máximo unido (píxeles). */
export function bridgeDashes(d, W, H, tPx) {
  const minRun = Math.max(6, Math.round(tPx*1.5)), maxGap = Math.max(3, Math.round(tPx*2.5));
  const scan = (fn) => {   // fn(gap, fill) por cada par de trazos largos seguidos en filas y columnas
    for (const vert of [false, true]) {
      const N = vert ? W : H, M = vert ? H : W, at = vert ? (a, b) => b*W + a : (a, b) => a*W + b;
      for (let a = 0; a < N; a++) {
        let s = -1, ps = -1, pe = -2;
        for (let b = 0; b <= M; b++) {
          const on = b < M && d[at(a, b)];
          if (on && s < 0) s = b;
          if (!on && s >= 0) {
            const e = b - 1;
            if (ps >= 0 && pe - ps + 1 >= minRun && e - s + 1 >= minRun) { const g = s - pe - 1; if (g > 0 && g <= maxGap) fn(g, () => { const v = d[at(a, pe)]; for (let q = pe + 1; q < s; q++) d[at(a, q)] = v; }); }
            ps = s; pe = e; s = -1;
          }
        }
      }
    }
  };
  const hist = new Array(maxGap + 1).fill(0);
  scan(g => hist[g]++);
  let mode = 0; for (let g = 1; g <= maxGap; g++) if (hist[g] > hist[mode]) mode = g;
  if (!mode || hist[mode] < 20) return 0;           // no es una lámina de paredes en trazos
  let G = mode; for (let g = mode + 1; g <= maxGap; g++) { if (hist[g] >= hist[mode]*0.02) G = g; else break; }
  scan((g, fill) => { if (g <= G) fill(); });
  return G;
}
