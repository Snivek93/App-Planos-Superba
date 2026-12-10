/* Escala real de un plano (metros por unidad del plano), sin pantalla.
   - scaleTexts: la escala escrita en la lámina ("ESCALA 1:150", "1 : 125", "1/8\" = 1'-0\"").
   - scaleFromDims: la medida real del dibujo según las cadenas de cotas: en una cadena (6.00 | 6.00 | 5.95…)
     la distancia entre los centros de dos cotas seguidas es la mitad de la suma de sus valores. Así la escala
     sale del propio dibujo, aunque el PDF se haya impreso más grande o más pequeño que su escala.
   - pickScale: junta las dos y dice qué tan segura es.
   Unidades del plano: las de la app (PDF_UNIT unidades por punto de PDF). */
import { PDF_UNIT } from '../core/constants.js';

export const M_AT_1 = 0.0254/72/PDF_UNIT;               // metros por unidad del plano a escala 1:1
export const STD = [10, 20, 25, 50, 75, 100, 125, 150, 200, 250, 300, 400, 500, 750, 1000, 1250, 1500, 2000, 2500, 5000];
const nearStd = (n, tol = 0.02) => STD.find(v => Math.abs(n/v - 1) <= tol) || null;

/* escalas escritas: [{n, x, y, s}] */
export function scaleTexts(lines) {
  const out = [];
  for (const l of lines || []) {
    const s = l.s.replace(/\s+/g, ' ').trim();
    if (/INDICAD|VARIAS|SIN ESCALA|S\/E\b|N\.?T\.?S|NOTA|REDUC|HOJAS? DE|DOBLE/i.test(s)) continue;
    const ctx = /ESC|SCALE/i.test(s);
    let m = s.match(/(?:^|[^\d.,\/])1\s*[:]\s*(\d{1,5}(?:[.,]\d+)?)(?![\d])/) || (ctx ? s.match(/(?:^|[^\d.,])1\s*\/\s*(\d{2,5})(?![\d"])/) : null);
    if (m) {
      const n = +m[1].replace(',', '.');
      // solo "1:150" en la línea, o con la palabra escala cerca: no "1:2" de una pendiente ni "1:1" de una nota
      if (n >= 5 && n <= 20000 && (ctx || /^\s*1\s*:\s*[\d.,]+\s*$/.test(s))) out.push({n, x: l.x, y: l.y, s});
      continue;
    }
    // pulgadas: 1/8" = 1'-0"  ·  1" = 20'
    m = s.match(/(\d+)\s*\/\s*(\d+)\s*["”]\s*=\s*1\s*['’]\s*-?\s*0?\s*["”]?/) ;
    if (m) { const n = 12*(+m[2])/(+m[1]); if (n >= 5 && n <= 5000) out.push({n, x: l.x, y: l.y, s}); continue; }
    m = s.match(/(?:^|\s)1\s*["”]\s*=\s*(\d+)\s*['’]/);
    if (m) out.push({n: 12*(+m[1]), x: l.x, y: l.y, s});
  }
  return out;
}

/* Escala según las cotas. nums: [{v, s, u, x, y, h, vert}] (números sueltos de la página).
   Devuelve {r, votes, dec} con r = valor de cota por unidad del plano, o null. */
export function scaleFromDims(nums) {
  const ok = (nums || []).filter(n => n.v > 0 && n.v < 100000 && n.h > 0);
  const votes = [];
  for (const vert of [false, true]) {
    const A = vert ? 'y' : 'x', O = vert ? 'x' : 'y';
    const list = ok.filter(n => n.vert === vert).sort((p, q) => p[O] - q[O] || p[A] - q[A]);
    // filas: mismo nivel y misma altura de letra
    let row = [];
    const flush = () => {
      if (row.length >= 3) {
        row.sort((p, q) => p[A] - q[A]);
        for (let i = 1; i < row.length; i++) {
          const a = row[i-1], b = row[i], g = b[A] - a[A];
          if (!(g > a.h*1.2)) continue;
          // las dos cotas con el mismo formato (2,95 y 8,90; 350 y 1200): números de otra cosa quedan fuera
          if ((a.s.includes('.') || a.s.includes(',')) !== (b.s.includes('.') || b.s.includes(','))) continue;
          votes.push({r: (a.v + b.v)/2/g, dec: a.s.includes('.') || a.s.includes(','), w: 1});
        }
      }
      row = [];
    };
    for (const n of list) {
      const last = row[row.length - 1];
      if (last && (Math.abs(n[O] - last[O]) > Math.max(1.5, n.h*0.35) || Math.abs(n.h/last.h - 1) > 0.15)) flush();
      row.push(n);
    }
    flush();
  }
  if (votes.length < 4) return null;
  // la escala más votada (ventana de ±1,5 %)
  const L = votes.map(v => Math.log(v.r)).sort((p, q) => p - q);
  let best = 0, bi = 0, j = 0;
  for (let i = 0; i < L.length; i++) { while (L[i] - L[j] > 0.03) j++; if (i - j + 1 > best) { best = i - j + 1; bi = i; } }
  if (best < 4) return null;
  const win = L.slice(bi - best + 1, bi + 1), mid = win[win.length >> 1], r = Math.exp(mid);
  const near = votes.filter(v => Math.abs(Math.log(v.r) - mid) <= 0.015);
  const dec = near.filter(v => v.dec).length > near.length/2;
  // segunda escala con votos parecidos: la lámina tiene dibujos a dos escalas y no se sabe cuál es la planta
  let second = 0; j = 0;
  for (let i = 0; i < L.length; i++) { while (L[i] - L[j] > 0.03) j++; if (Math.abs(L[i] - mid) > 0.08 && i - j + 1 > second) second = i - j + 1; }
  return {r, votes: best, total: votes.length, dec, second};
}

/* Junta escala escrita y cotas. near: [x, y] del dibujo principal (para elegir entre varias escalas escritas).
   Devuelve {m, n, how, conf, note} o null. m: metros por unidad del plano. */
export function pickScale(texts, dims, near) {
  const dist = t => near ? Math.hypot(t.x - near[0], t.y - near[1]) : 0;
  // de las cotas: la unidad (m, cm o mm) que da una escala razonable
  let d = null;
  if (dims) {
    const opts = [1, 0.01, 0.001].map(f => ({f, n: dims.r*f/M_AT_1})).filter(o => o.n >= 5 && o.n <= 20000);
    const textN = texts.map(t => t.n);
    let pick = opts.find(o => textN.some(n => Math.abs(o.n/n - 1) <= 0.03));
    if (!pick) pick = dims.dec ? opts.find(o => o.f === 1) : opts.find(o => o.f !== 1 && o.n >= 20 && o.n <= 1000 && nearStd(o.n, 0.03));
    if (!pick) pick = opts.find(o => o.n >= 20 && o.n <= 1000);
    if (pick) d = {n: pick.n, f: pick.f, votes: dims.votes, sure: dims.votes >= 6 && dims.second < dims.votes*0.6};
  }
  const unitTxt = f => f === 1 ? 'metros' : f === 0.01 ? 'centímetros' : 'milímetros';
  if (d) {
    const match = texts.filter(t => Math.abs(d.n/t.n - 1) <= 0.03).sort((p, q) => dist(p) - dist(q))[0];
    if (match) return {m: match.n*M_AT_1, n: match.n, how: 'texto+cotas', conf: 'alta',
      note: `Escala escrita 1:${fmtN(match.n)}, confirmada con ${d.votes} cotas del dibujo (en ${unitTxt(d.f)}).`};
    const std = nearStd(d.n, 0.015), n = std || d.n;
    const other = texts.length ? ` La escala escrita (${[...new Set(texts.map(t => '1:' + fmtN(t.n)))].join(', ')}) no coincide con las cotas: puede ser de otro dibujo de la lámina o el PDF se imprimió a otro tamaño. Se usaron las cotas.` : '';
    return {m: std ? std*M_AT_1 : d.n*M_AT_1, n, how: 'cotas', conf: d.sure ? (texts.length ? 'media' : 'alta') : 'media',
      note: `Medida con ${d.votes} cotas del dibujo (en ${unitTxt(d.f)}): equivale a 1:${fmtN(n)}.${other}`};
  }
  if (texts.length) {
    const ns = [...new Set(texts.map(t => t.n))];
    const t = texts.slice().sort((p, q) => dist(p) - dist(q))[0];
    return {m: t.n*M_AT_1, n: t.n, how: 'texto', conf: ns.length === 1 ? 'media' : 'baja',
      note: `Escala escrita 1:${fmtN(t.n)}${ns.length > 1 ? ` (la lámina tiene varias: ${ns.map(fmtN).map(v => '1:' + v).join(', ')}; se tomó la más cercana al dibujo)` : ''}. No hay cotas para confirmarla: compruébela midiendo algo conocido.`};
  }
  return null;
}
export const fmtN = n => Math.abs(n - Math.round(n)) < 0.05 ? String(Math.round(n)) : n.toFixed(1).replace('.', ',');
