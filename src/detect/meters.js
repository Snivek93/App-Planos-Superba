/* Escala real del plano A y metros lineales de paredes cortafuego.

   Escala: se guarda por archivo y página del arquitectónico (P.scales), así sirve en todas las hojas y planos
   que usan ese PDF. Se obtiene:
   - con 2 puntos y la medida real entre ellos (la más confiable si se eligen bien), o
   - automática: la escala escrita en la lámina, confirmada con las cadenas de cotas del dibujo.

   Metros lineales: se miden sobre las mismas paredes que se resaltan en rojo (con los ajustes a mano y los
   cargadores sobre puertas) más las trazadas a mano en la capa de paredes cortafuego. Se guardan en unidades
   del plano (S.auto.meters), así un cambio de escala no obliga a medir de nuevo. */
import { esc, PDF_UNIT } from '../core/constants.js';
import { P, RT, S, tool } from '../core/state.js';
import { rectPts, s2w, snapAngle, toLocal, toWorld, w2s } from '../core/geometry.js';
import { save } from '../core/storage.js';
import { parseLevels } from '../core/levels.js';
import { ensurePdf } from '../plans/load.js';
import { aFrameAt, planFrames } from '../plans/floors.js';
import { textRuns } from '../auto/text.js';
import { fmtN, M_AT_1, pickScale, scaleFromDims, scaleTexts } from '../auto/scale.js';
import { bridgeDashes, typicalThickness, wallLength } from '../auto/wallLength.js';
import { buildFireMask } from '../auto/walls.js';
import { axesBox, sheetAxes } from '../auto/align.js';
import { fireEdits, lintelsOn } from './vector.js';
import { curSheet } from '../project/model.js';

/* ---------- escala ---------- */
const keyOf = pa => pa && pa.fileId ? pa.fileId + '#' + (pa.page || 1) : null;
export function scaleOf(pa = S.plans.A) { const k = keyOf(pa); return k && P.scales ? P.scales[k] || null : null; }
function setScale(pa, sc) { const k = keyOf(pa); if (!k) return; P.scales = P.scales || {}; if (sc) P.scales[k] = {...sc, at: Date.now()}; else delete P.scales[k]; save(); }
export const fmtM = m => (Math.round(m*10)/10).toLocaleString('es-CR', {minimumFractionDigits: 1, maximumFractionDigits: 1});

/* textos de la página del plano A abierto */
async function pageText() {
  const pdf = await ensurePdf(RT.A), pg = await pdf.getPage(S.plans.A.page || 1);
  return textRuns(await pg.getTextContent(), pg.getViewport({scale: PDF_UNIT}).transform, PDF_UNIT);
}
/* Escala automática del plano A abierto. txt: textos ya leídos (opcional); near: centro del dibujo principal. */
export async function autoScale(txt, near) {
  if (!RT.A.isPdf) return {err: 'El plano A es una imagen: la escala automática necesita el PDF. Use 2 puntos y una medida.'};
  txt = txt || await pageText();
  if (!near) { const m = S.auto.meters; near = m && m.bbox ? [(m.bbox[0] + m.bbox[2])/2, m.bbox[3]] : [S.plans.A.w/2, S.plans.A.h/2]; }
  const sc = pickScale(scaleTexts(txt.lines), scaleFromDims(txt.nums), near);
  if (!sc) return {err: 'No encontré la escala escrita ni cadenas de cotas en la lámina. Use 2 puntos y una medida conocida.'};
  setScale(S.plans.A, sc);
  return sc;
}

/* ---------- 2 puntos (escala) y medir ---------- */
let pick = null;   // {pts: [[x, y]…] en unidades del plano A, mode: 'cal' | 'measure'}
export function startScalePick(mode, setTool, closePanel) {
  if (!RT.A.bmp) return 'Primero suba el plano A.';
  if (mode === 'measure' && !scaleOf()) return 'Primero ponga la escala (automática o con 2 puntos).';
  pick = {pts: [], mode};
  closePanel(); setTool('scaleA');
  return null;
}
export function scaleHint() {
  if (!pick) return '';
  if (pick.mode === 'measure') return pick.pts.length % 2 ? 'Toque el segundo punto.' : (pick.last ? `Distancia: <b>${fmtM(pick.last)} m</b>. Toque otro punto para medir de nuevo.` : 'Toque el primer punto de lo que quiere medir.');
  return pick.pts.length ? 'Toque el otro extremo de la medida.' : 'Toque un extremo de una medida conocida (una cota, el ancho de una puerta, la distancia entre dos ejes). Acérquese para tocar con precisión.';
}
export async function scaleTap(w, ask, toast, done) {
  if (!pick) return;
  const q = toLocal(S.plans.A, w);
  if (pick.mode === 'measure') {
    if (pick.pts.length >= 2) pick.pts = [];
    pick.pts.push(q);
    if (pick.pts.length === 2) { const sc = scaleOf(); pick.last = Math.hypot(pick.pts[1][0] - pick.pts[0][0], pick.pts[1][1] - pick.pts[0][1])*(sc ? sc.m : 0); }
    return;
  }
  pick.pts.push(q);
  if (pick.pts.length < 2) return;
  const u = Math.hypot(pick.pts[1][0] - pick.pts[0][0], pick.pts[1][1] - pick.pts[0][1]), sc = scaleOf();
  if (u < 2) { pick.pts = []; toast('Los dos puntos están demasiado cerca. Intente de nuevo.'); return; }
  const v = await ask({title: 'Medida real entre los dos puntos', input: sc ? (u*sc.m).toFixed(2) : '', placeholder: 'Por ejemplo 6.00',
    body: `Escriba la distancia real en metros.${sc ? ` Con la escala actual (1:${fmtN(sc.n)}) mide ${fmtM(u*sc.m)} m.` : ''}`, ok: 'Poner escala'});
  const m = parseFloat(String(v || '').replace(',', '.'));
  if (!(m > 0)) { pick.pts = []; return; }
  const mpu = m/u, n = mpu/M_AT_1;
  setScale(S.plans.A, {m: mpu, n, how: 'manual', conf: 'alta', note: `Con 2 puntos: ${fmtM(m)} m entre los puntos elegidos (equivale a 1:${fmtN(n)}).`});
  pick = null; done();
  toast(`Escala puesta: 1:${fmtN(n)}.`);
}
export function scaleCancel() { pick = null; }
export function drawScalePick(ctx, hover) {
  if (!pick || tool !== 'scaleA' || !pick.pts.length) return;
  const A = S.plans.A, pts = pick.pts.map(q => w2s(...toWorld(A, q)));
  const live = pts.length % 2 === 1 && hover ? [pts[pts.length - 1], hover] : pts.length === 2 ? pts : null;
  ctx.save(); ctx.strokeStyle = '#1E6FB8'; ctx.fillStyle = '#1E6FB8'; ctx.lineWidth = 2;
  if (live) { ctx.setLineDash([6, 4]); ctx.beginPath(); ctx.moveTo(...live[0]); ctx.lineTo(...live[1]); ctx.stroke(); ctx.setLineDash([]); }
  for (const s of pts.slice(-2)) { ctx.beginPath(); ctx.moveTo(s[0]-10, s[1]); ctx.lineTo(s[0]+10, s[1]); ctx.moveTo(s[0], s[1]-10); ctx.lineTo(s[0], s[1]+10); ctx.stroke(); ctx.beginPath(); ctx.arc(s[0], s[1], 5, 0, 7); ctx.stroke(); }
  if (live && pick.mode === 'measure' && scaleOf()) {
    const a = toLocal(A, s2w(...live[0])), b = toLocal(A, s2w(...live[1])), m = Math.hypot(b[0] - a[0], b[1] - a[1])*scaleOf().m;
    ctx.font = '700 13px "Barlow Semi Condensed", Barlow, sans-serif'; ctx.fillText(`${fmtM(m)} m`, live[1][0] + 10, live[1][1] - 10);
  }
  ctx.restore();
}

/* ---------- herramienta Medir (caja de herramientas, cualquier lámina) ----------
   Mide entre dos puntos en coordenadas de la vista. La escala sale del plano A bajo el primer punto (de su
   planta, si la lámina tiene plantas) o, si el A no tiene escala, del plano B. Si ninguno tiene, la primera
   medida pide cuánto mide en realidad y con eso pone la escala. */
export const fmtDist = m => m < 1 ? `${Math.round(m*100)} cm`
  : `${m.toLocaleString('es-CR', {minimumFractionDigits: 2, maximumFractionDigits: 2})} m`;
let ms = null;   // {segs: [[a, b, m]…] en coordenadas de la vista, p0, cal}
let shift = false;
if (typeof window !== 'undefined') for (const ev of ['keydown', 'keyup']) window.addEventListener(ev, e => { if (shift !== e.shiftKey) { shift = e.shiftKey; } });
/* plano de referencia en el punto w: {pa, fs (escala del marco), k} o null */
function refAt(w) {
  const hasA = RT.A && RT.A.bmp && S.plans.A && S.plans.A.fileId, hasB = RT.B && RT.B.bmp && S.plans.B && S.plans.B.fileId;
  let a = null;
  if (hasA) { const f = aFrameAt(w), pa = S.plans[f.k] || S.plans.A; a = {pa, fs: f.fr.s, k: 'A'}; }
  const b = hasB ? {pa: S.plans.B, fs: S.plans.B.s, k: 'B'} : null;
  if (a && scaleOf(a.pa)) return a;
  if (b && scaleOf(b.pa)) return b;
  return a || b;
}
/* metros por unidad de la vista en w (0 si no hay escala) */
function mpw(w) { const r = refAt(w), sc = r && scaleOf(r.pa); return sc ? sc.m/r.fs : 0; }
export function startMeasure() {
  if (!(RT.A && RT.A.bmp) && !(RT.B && RT.B.bmp)) return 'Primero suba un plano.';
  ms = {segs: [], p0: null, cal: false};
  return null;
}
export function measureCancel() { ms = null; }
export function measureClear() { if (ms) { ms.segs = []; ms.p0 = null; } }
export function measureCal() { if (ms) { ms.cal = true; ms.p0 = null; } }
export function measureHint() {
  if (!ms) return '';
  const r = refAt(ms.p0 || [0, 0]), sc = r && scaleOf(r.pa);
  if (ms.cal || !sc) return ms.p0 ? 'Toque el otro extremo de la medida conocida.'
    : `${sc ? '' : 'Este plano todavía no tiene escala. '}Toque los dos extremos de una medida conocida (una cota, la distancia entre dos ejes) y escriba cuánto mide.`;
  const last = ms.segs[ms.segs.length - 1];
  return ms.p0 ? 'Toque el segundo punto. Con Mayús queda recto (cada 15°).'
    : `${last ? `Última: <b>${fmtDist(last[2])}</b>. ` : ''}Toque el primer punto. <span class="muted">Escala del plano ${r.k}: 1:${fmtN(sc.n)}.</span>`;
}
export async function measureTap(w, sh, ask, toast) {
  if (!ms) return;
  if (!ms.p0) { ms.p0 = w; return; }
  const a = ms.p0, b = sh ? snapAngle(a, w) : w, d = Math.hypot(b[0] - a[0], b[1] - a[1]);
  ms.p0 = null;
  if (d < 1e-6) return;
  const r = refAt(a);
  if (!r) return;
  let f = mpw(a);
  if (ms.cal || !f) {
    const u = d/r.fs, sc = scaleOf(r.pa);
    if (u < 2) { toast('Los dos puntos están demasiado cerca. Acérquese e intente de nuevo.'); return; }
    const v = await ask({title: 'Medida real entre los dos puntos', input: sc ? (u*sc.m).toFixed(2) : '', placeholder: 'Por ejemplo 6.00',
      body: `Escriba la distancia real en metros. Con esto se pone la escala del plano ${r.k}.${sc ? ` Con la escala actual (1:${fmtN(sc.n)}) mide ${fmtDist(u*sc.m)}.` : ''}`, ok: 'Poner escala'});
    const m = parseFloat(String(v || '').replace(',', '.'));
    if (!(m > 0)) return;
    const mpu = m/u, n = mpu/M_AT_1;
    setScale(r.pa, {m: mpu, n, how: 'manual', conf: 'alta', note: `Con 2 puntos: ${fmtM(m)} m entre los puntos elegidos (equivale a 1:${fmtN(n)}).`});
    ms.cal = false; f = mpu/r.fs;
    toast(`Escala del plano ${r.k}: 1:${fmtN(n)}. Ya puede medir.`);
  }
  ms.segs.push([a, b, d*f]);
}
function label(ctx, txt, x, y) {
  ctx.font = '700 13px "Barlow Semi Condensed", Barlow, sans-serif';
  const tw = ctx.measureText(txt).width;
  ctx.fillStyle = 'rgba(255,255,255,.92)'; ctx.fillRect(x - tw/2 - 5, y - 10, tw + 10, 20);
  ctx.strokeStyle = '#1E6FB8'; ctx.lineWidth = 1; ctx.strokeRect(x - tw/2 - 5, y - 10, tw + 10, 20);
  ctx.fillStyle = '#123E66'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(txt, x, y);
}
function tick(ctx, s, t) {   // marca perpendicular en el extremo s de la dirección t
  const n = [-t[1], t[0]]; ctx.beginPath(); ctx.moveTo(s[0] + n[0]*7, s[1] + n[1]*7); ctx.lineTo(s[0] - n[0]*7, s[1] - n[1]*7); ctx.stroke();
}
export function drawMeasure(ctx, hover) {
  if (!ms || tool !== 'measure') return;
  ctx.save(); ctx.lineCap = 'round';
  const seg = (a, b, m, live) => {
    const A = w2s(...a), B = w2s(...b), L = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1, t = [(B[0] - A[0])/L, (B[1] - A[1])/L];
    ctx.strokeStyle = '#1E6FB8'; ctx.lineWidth = 2; ctx.setLineDash(live ? [6, 4] : []);
    ctx.beginPath(); ctx.moveTo(...A); ctx.lineTo(...B); ctx.stroke(); ctx.setLineDash([]);
    tick(ctx, A, t); tick(ctx, B, t);
    if (m > 0) label(ctx, fmtDist(m), (A[0] + B[0])/2, (A[1] + B[1])/2 - 16);
  };
  for (const [a, b, m] of ms.segs) seg(a, b, m, false);
  if (ms.p0) {
    const A = w2s(...ms.p0);
    ctx.strokeStyle = '#1E6FB8'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(A[0], A[1], 4, 0, 7); ctx.stroke();
    if (hover) {
      let b = s2w(...hover); if (shift) b = snapAngle(ms.p0, b);
      const f = ms.cal ? 0 : mpw(ms.p0);
      seg(ms.p0, b, Math.hypot(b[0] - ms.p0[0], b[1] - ms.p0[1])*f, true);
    }
  }
  ctx.restore();
}

/* ---------- metros lineales ---------- */
const LINT = 250, ADD = 251, HAND = 252;
/* ---------- paredes a mano ----------
   Se trazan con la polilínea (o línea, lápiz, rectángulo) en una capa de paredes cortafuego del plano A; cada
   capa es un tipo de pared. Se miden por su largo exacto, sin contar dos veces lo que pase sobre una pared
   automática ya medida ni sobre otra pared a mano. */
const NOT_WALL = new Set(['seal', 'text', 'table']);
export const isHandLayer = l => l && l.kind === 'cortafuego' && l.plan === 'A';
export function handMarks(st = S) {
  const ok = new Set(st.layers.filter(l => isHandLayer(l) && l.visible).map(l => l.id));
  return st.marks.filter(m => ok.has(m.layer) && !NOT_WALL.has(m.type) && m.pts && m.pts.length > 1);
}
const mpts = m => m.type === 'rect' ? rectPts(m) : m.pts;
export function polyLen(pts) { let L = 0; for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i-1][0], pts[i][1] - pts[i-1][1]); return L; }
/* huella de lo que se midió: si cambia algo, la medida queda vieja. La parte automática y la de paredes a mano
   van por separado: un cambio solo en las paredes a mano se vuelve a medir al instante. */
function autoSig() {
  const fx = fireEdits('A');
  return JSON.stringify([keyOf(S.plans.A), S.auto.fire.filter(r => r.on).map(r => [r.id, r.key, r.noDots !== false]),
    fx ? [fx.excl.length, fx.masks.length, fx.v || 0, (fx.adds || []).length, (fx.noLint || []).length, (fx.lint || []).length] : 0,
    lintelsOn('A'), (S.lvls || []).map(l => [l.a.map(Math.round), l.levels])]);
}
function handSig() { return JSON.stringify(handMarks().map(m => [m.id, m.layer, Math.round(mpts(m).reduce((a, q) => a + q[0]*1.37 + q[1], 0)*10)])); }
export function metersSig() { return autoSig() + '#' + handSig(); }
const gridK = p => Math.min(1, Math.sqrt(30e6/(p.w*p.h)));
/* largo de las paredes a mano. c: cobertura de las paredes automáticas {k, cs, GW, cov} o sin cov */
function measureHand(c, zr) {
  const p = S.plans.A, k = c.k, cs = c.cs, GW = Math.ceil(p.w*k/cs) + 2, GH = Math.ceil(p.h*k/cs) + 2;
  const auto = c.cov, prev = new Uint8Array(GW*GH), by = new Map(), zones = zr.map(() => 0);
  const near = (g, gx, gy) => { for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = gx + dx, Y = gy + dy; if (X >= 0 && Y >= 0 && X < GW && Y < GH && g[Y*GW + X]) return true; } return false; };
  const step = cs/k/2;
  let total = 0, out = 0, n = 0;
  for (const m of handMarks()) {
    const pts = mpts(m), cells = []; let len = 0; n++;
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = pts[i-1], [bx, by_] = pts[i], L = Math.hypot(bx - ax, by_ - ay), ns = Math.max(1, Math.ceil(L/step)), ds = L/ns;
      for (let j = 0; j < ns; j++) {
        const t = (j + 0.5)/ns, x = ax + (bx - ax)*t, y = ay + (by_ - ay)*t, gx = Math.floor(x*k/cs), gy = Math.floor(y*k/cs);
        cells.push(gy*GW + gx);
        if ((auto && near(auto, gx, gy)) || near(prev, gx, gy)) continue;
        len += ds;
        if (zr.length) { const z = zr.findIndex(r => x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3]); if (z >= 0) zones[z] += ds; else out += ds; }
      }
    }
    for (const q of cells) if (q >= 0 && q < prev.length) prev[q] = 1;
    by.set(m.layer, (by.get(m.layer) || 0) + len); total += len;
  }
  return {total, n, zones, out, by: [...by].map(([layer, u]) => ({layer, u}))};
}
const zoneRects = () => (S.lvls || []).map(l => [Math.min(l.a[0], l.a[2]), Math.min(l.a[1], l.a[3]), Math.max(l.a[0], l.a[2]), Math.max(l.a[1], l.a[3])]);
/* suma la parte automática (mt.a) y la de paredes a mano (h) */
function applyHand(mt, h) {
  const a = mt.a;
  mt.walls = a.walls + h.total; mt.lint = a.lint;
  mt.zones = a.zones.map((z, i) => ({...z, walls: z.walls + (h.zones[i] || 0)}));
  mt.out = a.out ? {walls: a.out.walls + h.out, lint: a.out.lint} : null;
  mt.hand = h.total; mt.handN = h.n;
  const names = Object.fromEntries(S.layers.map(l => [l.id, l.name]));
  mt.handBy = h.by.map(x => ({...x, name: names[x.layer] || 'Pared a mano'}));
  mt.sig = metersSig(); mt.at = Date.now();
}
/* Vuelve a medir solo las paredes a mano, sin rehacer la parte automática (si no cambió). Sin paredes
   automáticas, mide desde cero. Devuelve true si la medida quedó al día. */
export function refreshHand() {
  if (!RT.A.bmp || !curSheet() || curSheet().kind !== 'arq') return false;
  let mt = S.auto.meters; const as = autoSig(), noAuto = !S.auto.fire.some(r => r.on);
  if (mt && mt.sig === metersSig()) return true;
  let c = RT.A.meterAuto;
  if (noAuto && (!c || c.sig !== as)) {
    if (!handMarks().length && !mt) return false;
    const k = gridK(S.plans.A);
    c = RT.A.meterAuto = {sig: as, k, cs: Math.max(1, Math.round(4*k)), cov: null};
    if (!mt || !mt.a || mt.a.walls || mt.a.lint) {
      const lv = S.lvls || [];
      mt = S.auto.meters = {v: 2, t: 0, dash: 0, bbox: null, outside: 0, axBox: null, rules: [], adds: 0,
        a: {walls: 0, lint: 0, zones: lv.map(l => ({id: l.id, name: l.name, n: Math.max(1, parseLevels(l.levels).length), walls: 0, lint: 0})), out: lv.length ? {walls: 0, lint: 0} : null}};
      RT.A.meterLines = {sig: '', lines: []};
    }
  }
  if (!mt || !mt.a || !c || c.sig !== as) return false;
  applyHand(mt, measureHand(c, zoneRects()));
  if (RT.A.meterLines) RT.A.meterLines.sig = mt.sig;
  save();
  return true;
}
let refT = 0;
/* después de cada cambio en las marcas (llamado desde changed): se actualiza con una pausa corta */
export function refreshHandSoon(redraw) {
  const sh = curSheet(); if (!sh || sh.kind !== 'arq') return;
  clearTimeout(refT); refT = setTimeout(() => { const before = S.auto.meters && S.auto.meters.sig; if (refreshHand() && S.auto.meters.sig !== before && redraw) redraw(); }, 250);
}

/* Lo que queda fuera de box (dibujo principal): piezas de pared enteras fuera de la cuadrícula de ejes, como las
   muestras de la simbología o los detalles. Se pasan de d a una máscara aparte. */
function splitOutside(d, W, H, k, box) {
  const ex = new Uint8Array(W*H), seen = new Uint8Array(W*H), st = new Int32Array(W*H > 4e6 ? 4e6 : W*H);
  const bx = box.map(v => v*k); let moved = 0;
  for (let i0 = 0; i0 < d.length; i0++) {
    if (!d[i0] || seen[i0]) continue;
    // pieza conectada (8 vecinos)
    let top = 0, x0 = W, y0 = H, x1 = -1, y1 = -1; const px = [];
    st[top++] = i0; seen[i0] = 1;
    while (top) {
      const i = st[--top], x = i % W, y = (i / W) | 0; px.push(i);
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
        const j = Y*W + X; if (d[j] && !seen[j] && top < st.length) { seen[j] = 1; st[top++] = j; }
      }
    }
    if (x1 < bx[0] || x0 > bx[2] || y1 < bx[1] || y0 > bx[3]) { for (const i of px) { ex[i] = d[i]; d[i] = 0; } moved++; }
  }
  return moved ? ex : null;
}
/* Mide las paredes del arquitectónico abierto. fm: máscara ya armada (opcional); txt: textos de la página
   (opcional). Guarda y devuelve el resultado. */
export async function measureWalls(fm, txt) {
  const p = S.plans.A;
  if (!fm && S.auto.fire.some(r => r.on) && RT.A.vec) fm = buildFireMask();
  if (!fm) { const k = gridK(p), W = Math.ceil(p.w*k), H = Math.ceil(p.h*k); fm = {d: new Uint8Array(W*H), W, H, k, rules: []}; }
  else fm = {...fm, d: fm.d.slice()};
  const {d, W, H, k} = fm;
  // une cortes de un par de unidades (texto o símbolos sobre la pared) para no contar puntas de más
  closeSmall(d, W, H, Math.max(1, Math.round(1.5*k)));
  let t = typicalThickness(d, W, H, k);
  // paredes dibujadas en trazos: se unen los huecos del tamaño típico y se vuelve a tomar el espesor
  const dash = bridgeDashes(d, W, H, t*k);
  if (dash) t = typicalThickness(d, W, H, k);
  // dibujo principal: la cuadrícula de ejes (lo que queda entero fuera de ella es simbología, rótulo o detalles)
  let box = null, ex = null;
  try { if (RT.A.isPdf && RT.A.vec) { txt = txt && txt.items ? txt : await pageText(); box = axesBox(sheetAxes(txt.items, RT.A.vec.shapes)); } } catch (e) { console.warn(e); }
  if (box) ex = splitOutside(d, W, H, k, box);
  const lv = S.lvls || [], zones = zoneRects();
  const r = wallLength(d, W, H, k, t, zones);
  const part = (z, labs) => { let s = 0; for (const [key, v] of r.byZL) { const [zz, ll] = key.split('|').map(Number); if ((z === null || zz === z) && labs(ll)) s += v; } return s; };
  const isWall = l => l !== LINT, isLint = l => l === LINT;
  let bb = null;
  for (const o of r.lines) for (let i = 0; i < o.p.length; i += 2) { const x = o.p[i], y = o.p[i+1]; bb = bb ? [Math.min(bb[0], x), Math.min(bb[1], y), Math.max(bb[2], x), Math.max(bb[3], y)] : [x, y, x, y]; }
  const outside = ex ? wallLength(ex, W, H, k, t, null).total : 0;
  const res = {v: 2, t, dash: dash/k, bbox: bb, outside, axBox: box,
    rules: fm.rules.map((ru, i) => ({id: ru.id, name: ru.name, u: r.byLab.get(i + 1) || 0})).filter(x => x.u > 0),
    adds: r.byLab.get(ADD) || 0,
    a: {walls: part(null, isWall), lint: part(null, isLint),
      zones: lv.map((l, i) => ({id: l.id, name: l.name, n: Math.max(1, parseLevels(l.levels).length), walls: part(i, isWall), lint: part(i, isLint)})),
      out: lv.length ? {walls: part(-1, isWall), lint: part(-1, isLint)} : null}};
  // cobertura de las paredes automáticas, en celdas de ~0,6 espesores: lo que se trace a mano encima no se suma de nuevo
  const cs = t > 0 ? Math.max(1, Math.round(0.6*t*k)) : Math.max(1, Math.round(4*k));
  let cov = null;
  if (t > 0) {
    const GW = Math.ceil(W/cs) + 2; cov = new Uint8Array(GW*(Math.ceil(H/cs) + 2));
    for (let y = 0; y < H; y++) { const o = y*W, gy = Math.floor(y/cs)*GW; for (let x = 0; x < W; x++) if (d[o + x]) cov[gy + Math.floor(x/cs)] = 1; }
  }
  RT.A.meterAuto = {sig: autoSig(), k, cs, cov};
  applyHand(res, measureHand(RT.A.meterAuto, zones));
  S.auto.meters = res;
  RT.A.meterLines = {sig: res.sig, lines: r.lines};
  save();
  return res;
}
function closeSmall(d, W, H, g) {
  for (let y = 0; y < H; y++) { let last = -1; const o = y*W; for (let x = 0; x < W; x++) if (d[o + x]) { if (last >= 0 && x - last > 1 && x - last <= g + 1) for (let q = last + 1; q < x; q++) d[o + q] = d[o + last]; last = x; } }
  for (let x = 0; x < W; x++) { let last = -1; for (let y = 0; y < H; y++) if (d[y*W + x]) { if (last >= 0 && y - last > 1 && y - last <= g + 1) for (let q = last + 1; q < y; q++) d[q*W + x] = d[last*W + x]; last = y; } }
}
/* Escala y metros del arquitectónico abierto si todavía no los tiene (o están viejos). Para el modo automático. */
export async function ensureMeters({fm, lines, nums, items, quiet} = {}) {
  if (!scaleOf() && RT.A.isPdf) {
    const near = fm && fm.bbox ? [(fm.bbox[0] + fm.bbox[2])/2, fm.bbox[3]] : null;
    await autoScale(lines ? {lines, nums: nums || []} : null, near);
  }
  if (!S.auto.meters || S.auto.meters.sig !== metersSig()) if (!refreshHand()) await measureWalls(fm, lines ? {lines, nums, items} : null);
  return S.auto.meters;
}

/* Totales en metros de una medida guardada (con la escala sc): {walls, lint, total} por hoja, con niveles multiplicados */
export function metersTotals(mt, sc) {
  if (!mt || !sc) return null;
  const f = sc.m;
  if (mt.zones && mt.zones.length) {
    let w = 0, l = 0;
    for (const z of mt.zones) { w += z.walls*z.n; l += z.lint*z.n; }   // lo que queda fuera de los niveles no se suma
    return {walls: w*f, lint: l*f, total: (w + l)*f, multi: mt.zones.some(z => z.n > 1)};
  }
  return {walls: mt.walls*f, lint: mt.lint*f, total: (mt.walls + mt.lint)*f, multi: false};
}

/* ---------- panel (pestaña Detección de un arquitectónico) ---------- */
export function handLayers() { return S.layers.filter(isHandLayer); }
function handHtml() {
  const ls = handLayers(), cur = ls.find(l => l.id === S.handLayer) || ls[0], sc = scaleOf();
  const len = id => { const u = handMarks().filter(m => m.layer === id).reduce((a, m) => a + polyLen(mpts(m)), 0); return u && sc ? ` · ${fmtDist(u*sc.m)} trazados` : ''; };
  return `<div style="margin-top:12px"><b>Paredes a mano</b>
    <p class="help" style="margin-top:2px">Para las paredes que la detección no encuentra, o planos donde solo se pueden marcar a mano. Trace cada pared por su eje, de punta a punta: toque cada esquina y toque el último punto otra vez para terminar (Mayús: recto). Cada tipo de pared es una capa. Lo que pase sobre una pared automática u otra pared a mano no se cuenta dos veces.</p>
    <div class="btnrow"><select data-act="handLayer" aria-label="Tipo de pared">${ls.map(l => `<option value="${l.id}"${l === cur ? ' selected' : ''}>${esc(l.name)}</option>`).join('')}<option value="__new">+ Nuevo tipo de pared…</option></select>
    <button class="btn" data-act="handDraw">Trazar pared</button></div>
    ${ls.length ? `<p class="help" style="margin-top:4px">${ls.map(l => `<span class="ldot" style="--c:${l.color}"></span> ${esc(l.name)}: ${((n) => `${n} ${n === 1 ? 'tramo' : 'tramos'}`)(handMarks().filter(m => m.layer === l.id).length)}${len(l.id)}`).join('<br>')}</p>` : ''}</div>`;
}
const CONF = {alta: 'confiable', media: 'conviene comprobarla', baja: 'dudosa: compruébela'};
export function metersHtml() {
  const sh = curSheet(); if (!sh || sh.kind !== 'arq' || !RT.A.bmp) return '';
  refreshHand();
  const sc = scaleOf(), mt = S.auto.meters, stale = mt && mt.sig !== metersSig(), tot = metersTotals(mt, sc);
  const how = sc ? ({manual: 'con 2 puntos', 'texto+cotas': 'automática: escala escrita y cotas', cotas: 'automática: por las cotas', texto: 'automática: escala escrita'})[sc.how] || '' : '';
  const row = (name, u, extra = '') => `<tr><td>${esc(name)}${extra}</td><td class="num">${sc ? fmtM(u*sc.m) + ' m' : '—'}</td></tr>`;
  let tbl = '';
  if (mt) {
    tbl += mt.rules.map(r => row(r.name, r.u)).join('');
    if (mt.adds) tbl += row('Tramos agregados a mano (Afinar paredes)', mt.adds);
    for (const h of mt.handBy || []) if (h.u > 0) tbl += row(`A mano: ${(S.layers.find(l => l.id === h.layer) || h).name}`, h.u);
    if (mt.lint) tbl += row('Cargadores sobre puertas', mt.lint);
    if (mt.zones && mt.zones.length) {
      tbl += `<tr><th colspan="2" style="padding-top:8px">Por nivel de la lámina</th></tr>`;
      tbl += mt.zones.map(z => row(z.name, z.walls + z.lint, z.n > 1 ? ` <span class="muted">(× ${z.n} niveles = ${sc ? fmtM((z.walls + z.lint)*z.n*sc.m) + ' m' : '—'})</span>` : '')).join('');
      if (mt.out && mt.out.walls + mt.out.lint > 0) tbl += row('Fuera de los niveles marcados', mt.out.walls + mt.out.lint, ' <span class="muted">(no se suma)</span>');
    }
    if (mt.outside > 0) tbl += row('Fuera del dibujo principal: simbología, detalles', mt.outside, ' <span class="muted">(no se suma)</span>');
  }
  return `<div class="sect"><header><h3>Escala y metros lineales</h3></header>
    <p class="help" style="margin-top:4px">${sc ? `Escala <b>1:${fmtN(sc.n)}</b> (${esc(how)}; ${CONF[sc.conf] || ''}). ${esc(sc.note || '')}` : 'Sin escala todavía. Póngala para medir en metros.'}</p>
    <div class="btnrow"><button class="btn" data-act="scaleAuto">Escala automática</button><button class="btn" data-act="scale2p">Con 2 puntos y una medida</button>${sc ? '<button class="btn" data-act="measure">Medir</button>' : ''}</div>
    ${handHtml()}
    ${S.auto.fire.length || S.layers.some(l => l.kind === 'cortafuego' && S.marks.some(m => m.layer === l.id)) ? `
    <div class="btnrow" style="margin-top:8px"><button class="btn ${mt && !stale ? '' : 'primary'}" data-act="meters">${mt ? 'Medir de nuevo' : 'Calcular metros lineales'}</button></div>
    ${mt ? `${stale ? '<p class="help" style="color:#B45309">Las paredes cambiaron desde la última medida: vuelva a calcular.</p>' : ''}
      <table class="mtable">${tbl}
      <tr class="tot"><td>Total paredes cortafuego${tot && tot.multi ? ' (con niveles repetidos)' : ''}</td><td class="num">${tot ? fmtM(tot.walls) + ' m' : '—'}</td></tr>
      ${mt.lint ? `<tr class="tot"><td>Total con cargadores sobre puertas</td><td class="num">${tot ? fmtM(tot.total) + ' m' : '—'}</td></tr>` : ''}</table>
      <label class="chk"><input type="checkbox" data-act="showMeters"${S.auto.showMeters ? ' checked' : ''}> Ver en el plano las líneas medidas</label>
      <p class="help">Se mide el eje de cada pared resaltada en rojo, más medio espesor en cada punta libre (espesor típico ${sc ? fmtM(mt.t*sc.m*100) + ' cm' : '—'}).${mt.dash ? ` Las paredes están dibujadas en trazos: se unieron los cortes de hasta ${sc ? fmtM(mt.dash*sc.m*100) + ' cm' : ''} entre trazos.` : ''} Las zonas que borre o agregue en "Afinar paredes" cuentan igual que en el resaltado.</p>` : ''}` : '<p class="help">Elija primero las paredes cortafuego (arriba) o trácelas en la capa de paredes cortafuego.</p>'}</div>`;
}

/* líneas medidas sobre el plano */
export function drawMeterLines(ctx, setWorld, view) {
  const ml = RT.A && RT.A.meterLines;
  if (!S.auto.showMeters || !ml || !S.auto.meters || ml.sig !== S.auto.meters.sig || !S.plans.A.visible) return;
  for (const [fr] of planFrames('A')) {
    ctx.save(); setWorld(fr);
    const lw = 1.6/(view.z*(fr.s || 1));
    ctx.globalAlpha = 0.85;
    ctx.lineJoin = ctx.lineCap = 'round';
    for (const o of ml.lines) {
      ctx.strokeStyle = o.l === LINT ? '#D97706' : '#1D4ED8'; ctx.lineWidth = lw;
      ctx.beginPath(); for (let i = 0; i < o.p.length; i += 2) i ? ctx.lineTo(o.p[i], o.p[i+1]) : ctx.moveTo(o.p[i], o.p[i+1]); ctx.stroke();
    }
    ctx.restore();
  }
}
