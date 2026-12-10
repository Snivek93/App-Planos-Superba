/* Descargar todos los planos B en PDF, en un solo .zip.
   Cada PDF es la hoja del plano B a su tamaño real, con sus marcas, tablas y sellos; del plano A solo van
   las paredes cortafuego, recortadas a la hoja del B. Los planos se abren uno por uno por detrás; cada PDF
   se guarda en el navegador apenas sale, y cada pocos planos la página se recarga sola para soltar memoria
   y sigue donde iba. Al final se arma el .zip. */
import { $, esc, PDF_UNIT } from '../core/constants.js';
import { P, RT } from '../core/state.js';
import { DB, persistNow } from '../core/storage.js';
import { ask, toast } from '../ui/app.js';
import { homeOn, RT_BLANK, showHome } from '../project/model.js';
import { destroyPdf, ensurePdf } from '../plans/load.js';
import { closeSheet, openSheet } from '../project/sheets.js';
import { dropInactive } from '../project/files.js';
import { renderProject } from '../home/home.js';
import { zipStore } from './firestop.js';
import { baseName, saveFile } from './files.js';
import { exportPDFVector, loadPdfLib, PDFLib, SEAL_PDF_SIZES } from './pdf.js';

const PER_LOAD = 6;        // planos por tanda antes de recargar la página
let running = false, stopAsked = false, doneThisLoad = 0;
export function pdfBusy() { return running || !!(P && P.pdfJob); }

const clean = s => String(s || '').replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 90) || 'plano';
const sealsOf = sh => sh.state.marks.filter(m => m.type === 'seal').length;

export async function pdfZipDialog() {
  if (running || (P && P.pdfJob)) return P.pdfJob && !running ? runJob() : toast('Ya se están generando los PDF.');
  const pairs = Object.values(P.sheets).filter(s => s.kind === 'pair' && s.state.plans.B.fileId);
  if (!pairs.length) return toast('No hay planos de instalaciones (plano B) en el proyecto.');
  const groups = [];
  for (const sec of P.sections.filter(s => s.kind !== 'arq')) {
    for (const sub of [{id: null, name: ''}, ...sec.subs]) {
      const shs = pairs.filter(s => s.sec === sec.id && (s.sub || null) === sub.id);
      if (shs.length) groups.push({key: sec.id + '|' + (sub.id || ''), label: sec.name + (sub.name ? ' › ' + sub.name : ''), shs});
    }
  }
  const html = `<p class="muted small" style="margin:0 0 8px">Un PDF por plano B, del tamaño real de su hoja, con los sellos, tablas y marcas visibles. Del plano A solo van las paredes cortafuego (recortadas a la hoja del B). Todos salen en un .zip, en carpetas por sección.</p>
    <div class="autotbl" style="max-height:min(40vh,380px)"><table><thead><tr><th><label class="chk" style="margin:0"><input type="checkbox" id="zAll" checked> Sección</label></th><th>Planos</th><th>Con sellos</th></tr></thead><tbody>
    ${groups.map(g => `<tr><td><label class="chk" style="margin:0"><input type="checkbox" data-g="${g.key}" checked> ${esc(g.label)}</label></td><td>${g.shs.length}</td><td>${g.shs.filter(s => sealsOf(s)).length}</td></tr>`).join('')}
    </tbody></table></div>
    <label class="chk"><input type="checkbox" id="zSeals" checked> Solo los planos que tienen sellos</label>
    <label class="chk"><input type="checkbox" id="zFire" checked> Paredes cortafuego del plano A</label>
    <label class="chk"><input type="checkbox" id="zPipes"> Tuberías detectadas (resaltadas)</label>
    <label class="row"><span>Tamaño de los sellos en la hoja</span><select id="zSize">${SEAL_PDF_SIZES.map(([n, mm]) => `<option value="${mm}"${mm === (P.pdfSealMM ?? 4) ? ' selected' : ''}>${n} (${String(mm).replace('.', ',')} mm)</option>`).join('')}</select></label>`;
  const v = await ask({title: 'Descargar los planos B en PDF', html, wide: true,
    setup: r => { r.querySelector('#zAll').onchange = e => r.querySelectorAll('[data-g]').forEach(c => c.checked = e.target.checked); },
    buttons: [{label: 'Cancelar', value: null}, {label: 'Generar .zip', value: 'ok', primary: true}],
    read: r => ({groups: [...r.querySelectorAll('[data-g]:checked')].map(c => c.dataset.g), seals: r.querySelector('#zSeals').checked,
      fire: r.querySelector('#zFire').checked, pipes: r.querySelector('#zPipes').checked, size: +r.querySelector('#zSize').value})});
  if (!v) return;
  const ids = groups.filter(g => v.groups.includes(g.key)).flatMap(g => g.shs).filter(s => !v.seals || sealsOf(s)).map(s => s.id);
  if (!ids.length) return toast('No hay planos para descargar con esa selección.');
  P.pdfSealMM = v.size;
  P.pdfJob = {ids, total: ids.length, done: [], errs: [], notes: [], opt: {fire: v.fire, pipes: v.pipes, size: v.size}, at: Date.now()};
  await persistNow();
  runJob();
}

/* nombre del PDF dentro del .zip: sección/subsección/plano.pdf, sin repetir */
function zipPath(sh, used) {
  const sec = P.sections.find(s => s.id === sh.sec), sub = sec && sh.sub ? sec.subs.find(u => u.id === sh.sub) : null;
  const dir = [sec ? clean(sec.name) : 'Otros', sub ? clean(sub.name) : ''].filter(Boolean).join('/');
  let base = clean(sh.name), p = `${dir}/${base}.pdf`, i = 2;
  while (used.has(p)) p = `${dir}/${base} (${i++}).pdf`;
  used.add(p);
  return p;
}

async function runJob() {
  if (running) return;
  const job = P.pdfJob; if (!job) return;
  job.notes = job.notes || []; job.errs = job.errs || [];
  running = true; stopAsked = false;
  if (!homeOn) showHome();
  try { await loadPdfLib(); } catch (e) { console.error(e); }
  if (!PDFLib) { running = false; bar('No se pudo cargar el generador de PDF. Recargue la página.', true); return; }
  try {
    while (job.ids.length) {
      if (stopAsked) break;
      if (doneThisLoad >= PER_LOAD) {
        try { sessionStorage.setItem('cf-pdf-resume', '1'); } catch (e) {}
        bar('Liberando memoria…'); await persistNow(); location.reload(); return;
      }
      const id = job.ids[0], sh = P.sheets[id];
      if (sh) {
        bar(sh.name);
        try {
          // el plano B no se dibuja en pantalla: su hoja se copia tal cual del PDF original (más rápido y con mucha
          // menos memoria; algunas láminas tienen millones de trazos). Solo se cargan los arquitectónicos.
          await openSheet(id, {quiet: true, noB: true});
          const pb = sh.state.plans.B;
          if (P.active !== id || !pb.fileId) throw new Error('No se pudo abrir el plano');
          const rec = await DB.get('file:' + pb.fileId);
          if (!rec || !rec.blob) throw new Error('Falta el archivo del plano B en este navegador');
          if (!(rec.blob.type === 'application/pdf' || /\.pdf$/i.test(rec.name || ''))) throw new Error('El plano B no es un PDF');
          RT.B = Object.assign(RT_BLANK(), {isPdf: true, file: rec.blob, fileId: pb.fileId, name: rec.name, pages: pb.pages || 1});
          // plano nunca abierto: su tamaño sale del PDF; sin alinear con el A no se ponen paredes (caerían en otro lugar)
          const aligned = !!(sh.aSheet && !sh.initB && pb.w);
          if (!pb.w || !pb.h) {
            const pdf = await ensurePdf(RT.B), pg = await pdf.getPage(Math.min(pb.page || 1, pdf.numPages)), vp = pg.getViewport({scale: PDF_UNIT});
            pb.w = vp.width; pb.h = vp.height; pb.pages = pdf.numPages;
          }
          if (!aligned && job.opt.fire) job.notes.push(`${sh.name}: sin paredes cortafuego (el plano B no está alineado con un arquitectónico)`);
          let bytes;
          try { bytes = await exportPDFVector('B', false, {fire: job.opt.fire && aligned, pipes: job.opt.pipes, size: job.opt.size, returnBytes: true}); }
          finally { if (RT.B.pdf) destroyPdf(RT.B.pdf); }
          await DB.put('pdfz:' + id, {blob: new Blob([bytes], {type: 'application/pdf'})});
          job.done.push(id);
        } catch (e) { console.warn(e); job.errs.push({id, name: sh.name, err: e.message || String(e)}); }
        if (P.active) closeSheet();
        dropInactive();
        doneThisLoad++;
      }
      job.ids.shift();
      await persistNow();
    }
  } finally { running = false; }
  if (job.ids.length) { bar('Detenido', true); return; }
  await finish();
}

async function finish() {
  const job = P.pdfJob; if (!job) return;
  bar('Armando el .zip…');
  const used = new Set(), files = [];
  for (const id of job.done) {
    const rec = await DB.get('pdfz:' + id), sh = P.sheets[id];
    if (!rec || !rec.blob || !sh) continue;
    files.push([zipPath(sh, used), new Uint8Array(await rec.blob.arrayBuffer())]);
  }
  if (job.errs.length) files.push(['no-generados.txt', job.errs.map(e => `${e.name}: ${e.err}`).join('\r\n')]);
  if ((job.notes || []).length) files.push(['notas.txt', job.notes.join('\r\n')]);
  if (files.length) await saveFile(`${baseName()}-planos-B.zip`, zipStore(files, 'application/zip'), 'application/zip');
  for (const id of job.done) await DB.put('pdfz:' + id, null);
  const n = job.done.length, errs = job.errs;
  delete P.pdfJob; await persistNow();
  hideBar(); renderProject();
  if (errs.length) ask({title: 'PDF generados', html: `<p>${n} ${n === 1 ? 'PDF generado' : 'PDF generados'}. No se pudieron generar ${errs.length}:</p><ul>${errs.map(e => `<li>${esc(e.name)}: ${esc(e.err)}</li>`).join('')}</ul>`, buttons: [{label: 'Cerrar', value: null, primary: true}]});
  else toast(`${n} ${n === 1 ? 'PDF descargado' : 'PDF descargados'} en el .zip.`);
}

async function discard() {
  const job = P.pdfJob; if (!job) return;
  for (const id of job.done) await DB.put('pdfz:' + id, null);
  delete P.pdfJob; await persistNow(); hideBar(); renderProject();
}

/* ---------- avance ---------- */
function bar(txt, stopped) {
  let b = $('#pdfBar');
  if (!b) {
    b = document.createElement('div'); b.id = 'pdfBar'; b.className = 'jobbar'; b.setAttribute('role', 'status');
    b.innerHTML = '<div class="abtxt"><b>PDF de los planos</b><span data-t></span></div><div class="abprog"><i></i></div><button class="btn" data-x></button>';
    document.body.appendChild(b);
    b.querySelector('[data-x]').onclick = () => {
      if (running) { stopAsked = true; b.querySelector('[data-t]').textContent = ' · Deteniendo al terminar este plano…'; }
      else if (P.pdfJob) runJob();
    };
  }
  const job = P.pdfJob || {total: 0, ids: []}, done = job.total - job.ids.length;
  b.querySelector('[data-t]').textContent = ` · ${Math.min(done + (stopped ? 0 : 1), job.total)} de ${job.total} · ${txt}`;
  b.querySelector('i').style.width = Math.round(100*done/Math.max(1, job.total)) + '%';
  b.querySelector('[data-x]').textContent = stopped ? 'Continuar' : 'Detener';
  for (const x of b.querySelectorAll('[data-d]')) x.remove();
  if (stopped && P.pdfJob) {
    const mk = (t, fn) => { const d = document.createElement('button'); d.className = 'btn'; d.dataset.d = '1'; d.textContent = t; d.onclick = fn; b.appendChild(d); };
    if (job.done && job.done.length) mk('Descargar lo hecho', () => { P.pdfJob.ids = []; finish(); });
    mk('Cancelar', () => discard());
  }
}
function hideBar() { const b = $('#pdfBar'); if (b) b.remove(); }

/* Al arrancar: si la página se recargó sola para soltar memoria, sigue; si quedó a medias, lo ofrece. */
export function init() {
  let auto = false;
  try { auto = !!sessionStorage.getItem('cf-pdf-resume'); sessionStorage.removeItem('cf-pdf-resume'); } catch (e) {}
  const wait = setInterval(() => {
    if (!P) return;
    clearInterval(wait);
    if (!P.pdfJob) return;
    if (auto) setTimeout(runJob, 800); else bar('Quedó sin terminar', true);
  }, 300);
}
