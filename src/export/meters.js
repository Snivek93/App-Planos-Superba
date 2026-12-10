/* Metros lineales de paredes cortafuego de todo el proyecto: una fila por arquitectónico, con su escala,
   las paredes, lo que pasa sobre puertas y ventanas (dinteles) y el total con los niveles que repite.
   "Calcular" abre por detrás los arquitectónicos que falten o hayan cambiado, les saca la escala si no
   tienen y mide las paredes. Se descarga en Excel. */
import { esc } from '../core/constants.js';
import { P, RT, S } from '../core/state.js';
import { persistNow } from '../core/storage.js';
import { ask, toast } from '../ui/app.js';
import { closeSheet, openSheet } from '../project/sheets.js';
import { dropInactive } from '../project/files.js';
import { ensureVec } from '../detect/vector.js';
import { ensureMeters, fmtM, metersTotals, scaleOf } from '../detect/meters.js';
import { baseName, saveFile } from './files.js';
import { xlsxBlob } from './firestop.js';

const HOW = {manual: '2 puntos', 'texto+cotas': 'escrita y cotas', cotas: 'cotas', texto: 'escrita'};
const arqSheets = () => Object.values(P.sheets).filter(s => s.kind === 'arq')
  .sort((a, b) => a.name.localeCompare(b.name, 'es', {numeric: true}));

function rowOf(sh) {
  const st = sh.state, sc = scaleOf(st.plans.A), mt = st.auto && st.auto.meters, tot = metersTotals(mt, sc);
  const hasWalls = (st.auto && st.auto.fire || []).some(r => r.on) || st.layers.some(l => l.kind === 'cortafuego' && st.marks.some(m => m.layer === l.id));
  let state = '';
  if (!hasWalls) state = 'Sin paredes cortafuego marcadas';
  else if (!mt) state = 'Sin medir';
  else if (!sc) state = 'Sin escala';
  else if (sc.conf && sc.conf !== 'alta') state = 'Escala por comprobar';
  return {sh, sc, mt, tot, hasWalls, state, zones: mt && mt.zones && mt.zones.length ? mt.zones : null};
}

function tableHtml(rows) {
  const g = rows.reduce((a, r) => (r.tot ? {w: a.w + r.tot.walls, l: a.l + r.tot.lint} : a), {w: 0, l: 0});
  const sc = r => r.sc ? `1:${r.sc.n}<br><span class="muted small">${HOW[r.sc.how] || r.sc.how}</span>` : '—';
  const lv = r => r.zones ? r.zones.map(z => `${esc(z.name)} ×${z.n}`).join('<br>') : '—';
  return `<div class="autotbl" style="max-height:min(52vh,460px)"><table class="mtable"><thead><tr><th>Arquitectónico</th><th>Escala</th><th>Niveles</th><th>Paredes (m)</th><th>Sobre puertas (m)</th><th>Total (m)</th><th></th></tr></thead><tbody>
    ${rows.map(r => `<tr><td>${esc(r.sh.name)}</td><td>${sc(r)}</td><td class="small">${lv(r)}</td><td class="num">${r.tot ? fmtM(r.tot.walls) : '—'}</td><td class="num">${r.tot ? fmtM(r.tot.lint) : '—'}</td><td class="num"><b>${r.tot ? fmtM(r.tot.total) : '—'}</b></td><td class="small ${r.state && r.state !== 'Escala por comprobar' ? 'warn' : 'muted'}">${esc(r.state)}</td></tr>`).join('')}
    </tbody><tfoot><tr><th colspan="3">Total del proyecto</th><th class="num">${fmtM(g.w)}</th><th class="num">${fmtM(g.l)}</th><th class="num">${fmtM(g.w + g.l)}</th><th></th></tr></tfoot></table></div>`;
}

export async function metersDialog() {
  const arqs = arqSheets();
  if (!arqs.length) return toast('El proyecto no tiene arquitectónicos.');
  for (;;) {
    const rows = arqs.map(rowOf), todo = rows.filter(r => r.hasWalls && (!r.mt || !r.sc)).length;
    const html = `<p class="muted small" style="margin:0 0 8px">Largo de las paredes cortafuego por el eje, a la escala de cada lámina. Las que pasan sobre puertas y ventanas van aparte. Si la lámina tiene niveles marcados, cada zona se multiplica por los niveles que representa. La simbología y los detalles fuera del dibujo principal no se suman.</p>
      ${tableHtml(rows)}
      <p class="muted small" style="margin:8px 0 0">«Calcular» abre por detrás los arquitectónicos que falten o que cambiaron desde la última medición. Para revisar o corregir la escala de una lámina, ábrala: pestaña Detección › Escala.</p>`;
    const v = await ask({title: 'Metros lineales de paredes cortafuego', html, wide: true,
      buttons: [{label: 'Cerrar', value: null}, {label: todo ? `Calcular (${todo} pendientes)` : 'Recalcular', value: 'calc'}, {label: 'Descargar Excel', value: 'xlsx', primary: true}]});
    if (v === 'calc') { await calcAll(arqs); continue; }
    if (v === 'xlsx') await download(arqs.map(rowOf));
    return;
  }
}

async function calcAll(arqs) {
  const back = P.active, errs = [];
  let i = 0;
  for (const sh of arqs) {
    i++;
    const r = rowOf(sh); if (!r.hasWalls) continue;
    toast(`Midiendo ${i} de ${arqs.length}: ${sh.name}`);
    try {
      // si otra tarea de fondo estaba cargando un plano, el primer intento puede fallar: se reintenta una vez
      for (let k = 0; k < 2; k++) {
        await openSheet(sh.id, {quiet: true});
        if (P.active === sh.id && RT.A.bmp) break;
        await new Promise(r => setTimeout(r, 1500));
      }
      if (P.active !== sh.id || !RT.A.bmp) throw new Error('No se pudo abrir el plano');
      if (S.auto.fire.some(f => f.on) && RT.A.isPdf && !RT.A.vec) await ensureVec('A');
      await ensureMeters({quiet: true});
    } catch (e) { console.warn(e); errs.push(`${sh.name}: ${e.message || e}`); }
    if (P.active && P.active !== back) closeSheet();
    dropInactive();
  }
  await persistNow();
  if (errs.length) await ask({title: 'Metros lineales', html: `<p>No se pudieron medir:</p><ul>${errs.map(e => `<li>${esc(e)}</li>`).join('')}</ul>`, buttons: [{label: 'Seguir', value: null, primary: true}]});
}

async function download(rows) {
  const r1 = x => Math.round(x*100)/100;
  const aoa = [['Metros lineales de paredes cortafuego'], [P.name || ''], [],
    ['Arquitectónico', 'Escala', 'Cómo se obtuvo', 'Zona / niveles', 'Veces', 'Paredes (m)', 'Sobre puertas (m)', 'Total (m)', 'Observación']];
  const bold = [0, 3];
  let gw = 0, gl = 0;
  for (const r of rows) {
    const f = r.sc ? r.sc.m : 0, scTxt = r.sc ? `1:${r.sc.n}` : '', how = r.sc ? HOW[r.sc.how] || r.sc.how : '';
    if (r.zones && f) {
      for (const z of r.zones) aoa.push([r.sh.name, scTxt, how, z.name, z.n, r1(z.walls*f*z.n), r1(z.lint*f*z.n), r1((z.walls + z.lint)*f*z.n), r.state]);
      if (r.mt.out && r.mt.out.walls + r.mt.out.lint > 0) aoa.push([r.sh.name, scTxt, how, 'Fuera de los niveles marcados (no se suma)', '', r1(r.mt.out.walls*f), r1(r.mt.out.lint*f), '', '']);
    } else aoa.push([r.sh.name, scTxt, how, '', r.tot ? 1 : '', r.tot ? r1(r.tot.walls) : '', r.tot ? r1(r.tot.lint) : '', r.tot ? r1(r.tot.total) : '', r.state]);
    if (r.tot) { gw += r.tot.walls; gl += r.tot.lint; }
  }
  bold.push(aoa.length);
  aoa.push(['Total del proyecto', '', '', '', '', r1(gw), r1(gl), r1(gw + gl), '']);
  // detalle por tipo de pared (una lámina sin niveles: tal cual; con niveles: el largo dibujado, sin multiplicar)
  aoa.push([], ['Detalle por tipo de pared (largo dibujado en la lámina, sin multiplicar por niveles)']); bold.push(aoa.length - 1);
  aoa.push(['Arquitectónico', 'Tipo', '', '', '', 'Largo (m)']); bold.push(aoa.length - 1);
  for (const r of rows) {
    if (!r.mt || !r.sc) continue;
    const f = r.sc.m;
    for (const ru of r.mt.rules) aoa.push([r.sh.name, ru.name, '', '', '', r1(ru.u*f)]);
    if (r.mt.adds) aoa.push([r.sh.name, 'Tramos agregados a mano', '', '', '', r1(r.mt.adds*f)]);
    for (const h of r.mt.handBy || []) if (h.u > 0) aoa.push([r.sh.name, `A mano: ${h.name}`, '', '', '', r1(h.u*f)]);
    if (!r.mt.handBy && r.mt.hand) aoa.push([r.sh.name, 'Paredes a mano', '', '', '', r1(r.mt.hand*f)]);
    if (r.mt.lint) aoa.push([r.sh.name, 'Sobre puertas y ventanas', '', '', '', r1(r.mt.lint*f)]);
    if (r.mt.outside) aoa.push([r.sh.name, 'Fuera del dibujo principal: simbología, detalles (no se suma)', '', '', '', r1(r.mt.outside*f)]);
  }
  const blob = xlsxBlob('Metros', aoa, [34, 9, 16, 34, 7, 12, 16, 11, 28], bold);
  await saveFile(`${baseName()}-metros-paredes.xlsx`, blob, blob.type);
}
