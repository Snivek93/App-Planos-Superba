/* Abrir, crear, mover y eliminar hojas (arquitectónicos y planos de instalaciones). */
import { $, esc, isMobile, LITE, pdfjsLib, pdfReady } from '../core/constants.js';
import { P, RT, S, sel, stateVars } from '../core/state.js';
import { dirty } from '../canvas/render.js';
import { setTool } from '../editor/tools.js';
import { fit } from '../canvas/view.js';
import { renderPlans } from '../panels/planos.js';
import { isStale, persistNow, save } from '../core/storage.js';
import { ask, closePanel, renderAll, renderTop, toast } from '../ui/app.js';
import { floorsVars } from '../plans/floors.js';
import { needVecInBackground, pathCache } from '../detect/vector.js';
import { adoptCats, arqState, blankState, catKey, curSheet, hideHome, homeOn, isPdfFile, isPlanFile, normState, pid, RT_BLANK, secLabel, sheetsOf, showHome, stripExt, subById } from './model.js';
import { gcFiles, loadPlanFile, storeFile, trimInactive } from './files.js';
import { commitShared, injectShared } from './shared.js';
import { renderProject } from '../home/home.js';
import { aPickerHtml, arqLevelOptions, normEntries, parseALevel, readAPicker, setViewLevel, syncLevelFloors, wireAPicker } from '../plans/arqlevels.js';
import { altOnly, clearExtras, extraKeys, setupExtras } from '../plans/extraA.js';
import { hasAlt, prepareAlt, syncAltFloors } from '../plans/altA.js';
import { syncSealDiams } from '../panels/sellos.js';
import { alignPending } from '../plans/floors.js';
import { autoWalls } from '../detect/wall.js';
import { cancelBackground, destroyPdf, openPdf } from '../plans/load.js';

/* --- abrir hojas --- */
/* Liberar memoria: el navegador no devuelve toda la memoria que usa al preparar cada plano, así que después de
   abrir varios planos distintos la página se recarga sola (se guarda todo antes) y abre el plano pedido.
   Así la app no va acumulando memoria hasta trabar una computadora de 4 u 8 GB. */
const opened = new Set();
const MEM_LIMIT = isMobile ? 3 : LITE ? 4 : 6;
async function freeMemoryAndOpen(id) {
  if (isStale() || opened.has(id) || opened.size < MEM_LIMIT) return false;
  try {
    P.active = id; P.last = id;
    await persistNow();
    sessionStorage.setItem('cf-mem-reload', '1');
  } catch (e) { return false; }
  toast('Liberando memoria…');
  location.reload();
  return true;
}
export function memReloadNotice() {
  try { if (sessionStorage.getItem('cf-mem-reload')) { sessionStorage.removeItem('cf-mem-reload'); toast('Se liberó memoria (la app se recarga sola después de abrir varios planos).'); } } catch (e) {}
}
export async function openSheet(id, opt = {}) {
  const sh = P.sheets[id]; if (!sh) return;
  cancelBackground();
  if (!opt.quiet) { if (await freeMemoryAndOpen(id)) return; opened.add(id); }
  // opt.quiet: se abre por detrás sin salir del inicio (para completar datos de varios planos seguidos)
  commitShared(); if (!opt.quiet) hideHome();
  if (P.active !== id) setViewLevel(null);
  P.active = id; if (!opt.quiet) P.last = id; stateVars.S = sh.state;
  if (sh.kind === 'pair') injectShared(sh);
  sel.clear(); stateVars.cur = null; stateVars.align = null; floorsVars.solo = null; floorsVars.floorDraft = null; stateVars.gesture = null; stateVars.undoStack = []; stateVars.redoStack = [];
  pathCache.clear();
  clearExtras(); RT.A = RT_BLANK(); RT.B = RT_BLANK();
  if (S.plans.A.fileId) RT.A.loading = true;
  if (sh.kind === 'pair') setupExtras(sh);
  if (!opt.quiet) { setTool('select'); renderAll(); if (isMobile || innerWidth <= 820) closePanel(); }
  // A y B se cargan a la vez (B espera a A solo la primera vez, para ajustar su escala)
  const initB = opt.initB || sh.initB, loads = [];
  if (S.plans.A.fileId) loads.push(loadPlanFile('A', S.plans.A.fileId, S.plans.A.page));
  for (const k of extraKeys) if (S.plans[k].fileId && !altOnly.has(k)) loads.push(loadPlanFile(k, S.plans[k].fileId, S.plans[k].page));
  // opt.noB: solo para leer el plano A (completar el tipo de pared de varios planos seguidos sin cargar cada plano B)
  if (sh.kind === 'pair' && S.plans.B.fileId && !opt.noB) {
    if (initB) { await Promise.all(loads); loads.length = 0; if (P.active !== id) return; }
    loads.push(loadPlanFile('B', S.plans.B.fileId, S.plans.B.page, {initB}));
  }
  await Promise.all(loads);
  // solo lectura del plano A: no se ajusta nada que dependa del plano B (escala, plantas, diámetros)
  if (opt.noB) { if (P.active === id) { if (!opt.quiet) renderAll(); trimInactive(); } return; }
  if (sh.initB) { delete sh.initB; save(); }
  if (P.active !== id) return;
  if (syncLevelFloors(sh) && S.floors.some(f => f.src)) toast('Se crearon las plantas de los niveles elegidos. Revise en Planos que cada una calce con el plano B.');
  renderAll(); fit(); save(); needVecInBackground(); trimInactive();
  if (sh.kind === 'pair') syncSealDiams();
  if (S.floors.some(f => f.pending)) { await alignPending(); if (P.active === id) { renderAll(); fit(); save(); } }
  if (P.active === id && hasAlt(sh)) { syncAltFloors(sh); if (S.aView === 'losa') { await prepareAlt(); if (P.active === id) { renderAll(); save(); } } }
  if (P.active === id) wallsOnOpen(id);
}

/* sellos de pared sin tipo de pared: se toma el del plano A debajo, o panel de yeso 2 h si no hay pared marcada */
export function wallsOnOpen(id) {
  return autoWalls().then(r => {
    if (!r || P.active !== id) return r;
    save(); renderAll();
    if (r.n) toast(`Tipo de pared completado en ${r.n} ${r.n === 1 ? 'sello' : 'sellos'} de pared: ${r.found} del plano A${r.none ? `, ${r.none} sin pared cortafuego debajo (se toman como panel de yeso, 2 horas)` : ''}.`);
    return r;
  }).catch(() => null);
}

export function closeSheet() {
  commitShared(); setViewLevel(null); clearExtras(); P.active = null; stateVars.S = blankState(); RT.A = RT_BLANK(); RT.B = RT_BLANK();
  stateVars.undoStack = []; stateVars.redoStack = []; sel.clear(); stateVars.cur = null; renderAll(); dirty();
}

export async function changePage(k, page) {
  const p = S.plans[k]; if (!p.fileId) return;
  p.page = page;
  await loadPlanFile(k, p.fileId, page);
  renderPlans(); fit(); save();
}

/* --- crear hojas --- */
export async function addArqFiles(list) {
  const files = [...list].filter(isPlanFile);
  if (!files.length) return toast('Use archivos PDF, PNG o JPG.');
  let first = null, n = 0;
  for (const f of files) {
    toast(`Agregando "${f.name}"…`);
    const fid = await storeFile(f, f.name);
    let pages = 1;
    if (isPdfFile(f)) await pdfReady().catch(() => null);
    if (isPdfFile(f) && pdfjsLib) { try { const d = await openPdf(f, true); pages = d.numPages; destroyPdf(d); } catch (e) {} }
    let use = [1];
    if (pages > 1) {
      const all = await ask({title:'PDF con varias páginas', body:`"${f.name}" tiene ${pages} páginas. ¿Agrega cada página como una hoja de arquitectónicos?`, buttons:[{label:'Solo la primera', value:'one'}, {label:'Todas las páginas', value:'all', primary:true}]});
      if (all === 'all') use = Array.from({length:pages}, (_, i) => i + 1);
    }
    for (const pg of use) {
      const id = pid('h');
      P.sheets[id] = {id, kind:'arq', name: stripExt(f.name) + (use.length > 1 ? ` · pág. ${pg}` : ''), sec:'arq', sub:null, state:arqState(fid, pg), order:Date.now() + pg};
      first = first || id; n++;
    }
  }
  save(); renderProject();
  toast(`${n} ${n === 1 ? 'hoja agregada' : 'hojas agregadas'} a Arquitectónicos. Ábrala para marcar las paredes cortafuego.`);
  if (first) { if (homeOn) { P.last = first; renderProject(); renderTop(); } else await openSheet(first); }
}

export function espLocOptions(sec, sub) {
  return P.sections.filter(s => s.kind !== 'arq').map(s => `<option value="${s.id}|"${s.id === sec && !sub ? ' selected' : ''}>${esc(s.name)}</option>` +
    s.subs.map(u => `<option value="${s.id}|${u.id}"${s.id === sec && u.id === sub ? ' selected' : ''}>${esc(s.name)} › ${esc(u.name)}</option>`).join('')).join('');
}

export function arqOptions(sel) { return sheetsOf('arq').map(a => `<option value="${a.id}"${a.id === sel ? ' selected' : ''}>${esc(a.name)}</option>`).join(''); }

export let pendingB = null;

export function newPairDialog(sec, sub, file) {
  if (file) return addPairFiles([file], sec, sub);
  pendingB = {sec, sub}; $('#fileB').click();   // sin arquitectónicos también se puede: el plano B queda sin plano A
}

export async function addPairFiles(list, sec, sub) {
  const files = [...list].filter(isPlanFile).sort((x, y) => x.name.localeCompare(y.name, 'es', {numeric:true}));
  if (!files.length) return toast('Use archivos PDF, PNG o JPG.');
  const arqs = sheetsOf('arq');
  if (!sec) { const c = curSheet(); if (c && c.kind === 'pair') { sec = c.sec; sub = c.sub; } else sec = P.sections.find(s => s.kind !== 'arq')?.id; }
  const defA = (P.lastA && P.sheets[P.lastA]) ? P.lastA : (arqs[0] ? arqs[0].id : '');
  const many = files.length > 1;
  const html = `<label class="row"><span>Sección</span><select id="npLoc">${espLocOptions(sec, sub)}</select></label>
    ${many ? `<label class="row"><span>Plano A (arquitectónico) para todos</span><select id="npAll">${arqLevelOptions(defA, P.lastLv)}</select></label>` : ''}
    ${many ? `<div class="row"><span class="muted small">Nombre y plano A de cada uno</span><div class="bfiles">${files.map((f, i) => `<div class="bfile" data-i="${i}"><input type="text" data-n value="${esc(stripExt(f.name))}" aria-label="Nombre del plano ${i + 1}"><select data-a aria-label="Plano A del plano ${i + 1}">${arqLevelOptions(defA, P.lastLv)}</select></div>`).join('')}</div></div>
    ${sheetsOf('arq').some(a => (a.state.lvls || []).length) ? '<p class="muted small" style="margin:0">Puede elegir la hoja completa o un nivel. Para usar varios niveles (también de otras láminas), use después "Cambiar" en el plano A.</p>' : ''}`
    : `<label class="row"><span>Nombre</span><input type="text" id="npName" value="${esc(stripExt(files[0].name))}"></label>
    <div class="row"><span>Plano A (arquitectónico)</span>${aPickerHtml({a: defA, lv: P.lastA === defA ? (P.lastLv || []) : [], more: P.lastA === defA ? (P.lastMore || []) : []})}</div>`}`;
  const v = await ask({title: many ? `Agregar ${files.length} planos de instalaciones` : 'Nuevo plano de instalaciones', html, wide: many,
    buttons:[{label:'Cancelar', value:null}, {label: many ? `Agregar ${files.length} planos` : 'Crear', value:'ok', primary:true}],
    setup: r => { const all = r.querySelector('#npAll'); if (all) all.onchange = () => r.querySelectorAll('[data-a]').forEach(x => x.value = all.value); wireAPicker(r); },
    read: r => many ? {loc: r.querySelector('#npLoc').value, rows: [...r.querySelectorAll('.bfile')].map(row => ({name: row.querySelector('[data-n]').value.trim(), a: row.querySelector('[data-a]').value}))}
      : {loc: r.querySelector('#npLoc').value, rows: [{name: r.querySelector('#npName').value.trim(), pick: readAPicker(r)}]}});
  if (!v) return;
  const [s, u] = v.loc.split('|');
  const wasOpen = !homeOn && !!P.active;
  let first = null;
  for (const [i, f] of files.entries()) {
    toast(many ? `Agregando ${i + 1} de ${files.length}: "${f.name}"…` : 'Creando el plano…');
    const fid = await storeFile(f, f.name);
    const st = normState(null);
    st.plans.B.fileId = fid; st.plans.B.page = 1;
    st.below = !!(u && subById(s, u)?.below);
    const id = pid('h'), row = v.rows[i] || {};
    const pa = row.pick ? {a: row.pick.a, lv: row.pick.lv} : parseALevel(row.a || defA), more = row.pick ? row.pick.more.filter(m => m.aSheet !== pa.a) : [];
    const aId = pa.a && P.sheets[pa.a] ? pa.a : null;   // null: sin plano A (solo el plano B)
    P.sheets[id] = {id, kind:'pair', name: row.name || stripExt(f.name), sec:s, sub:u || null, aSheet: aId, aLevels: aId ? pa.lv : [], state:st, order:Date.now() + i, initB:true};
    if (aId && more.length) P.sheets[id].aMore = more;
    if (aId) { P.lastA = aId; P.lastLv = pa.lv; P.lastMore = more.length ? more : null; }
    first = first || id;
  }
  save();
  if (!many && (wasOpen || !homeOn)) { await openSheet(first); toast('Plano creado. En la pestaña Planos defina las plantas o alinee el plano B.'); return; }
  P.last = first; renderProject(); renderTop();
  toast(`${files.length} ${files.length === 1 ? 'plano agregado' : 'planos agregados'} a ${secLabel({sec:s, sub:u || null})}.`);
}

export async function chooseA() {
  const sh = curSheet(); if (!sh || sh.kind !== 'pair') return;
  const v = await ask({title:'Plano A (arquitectónico)', body:'Las paredes marcadas en esas hojas de arquitectónicos aparecen en este plano.', wide:true,
    html: aPickerHtml({a: sh.aSheet, lv: sh.aLevels, more: sh.aMore}),
    setup: wireAPicker,
    buttons:[{label:'Cancelar', value:null}, {label:'Usar este', value:'ok', primary:true}],
    read: r => readAPicker(r)});
  if (!v) return;
  const key = x => JSON.stringify([x.a, x.lv, (x.more || []).map(m => [m.aSheet, m.aLevels])]);
  if (key(v) !== key({a: sh.aSheet, lv: sh.aLevels || [], more: sh.aMore || []})) await setPairA(sh, v.a, v.lv, v.more);
}

/* quitar el plano A: el plano de instalaciones queda solo con el plano B (las paredes siguen en su arquitectónico) */
export async function removeA() {
  const sh = curSheet(); if (!sh || sh.kind !== 'pair' || !sh.aSheet) return;
  const arq = P.sheets[sh.aSheet];
  const ok = await ask({title:'Quitar el plano A', html:`<p>Este plano queda solo con el plano B. Se dejan de ver las paredes de <b>${esc(arq ? arq.name : 'el arquitectónico')}</b>, pero no se borran: siguen en esa hoja y vuelven si la elige de nuevo con "Elegir arquitectónico".</p><p>Los sellos, los trazos y las plantas de este plano se conservan, con sus niveles.</p>`,
    buttons:[{label:'Cancelar', value:false}, {label:'Quitar plano A', value:true, danger:true}]});
  if (!ok) return;
  await setPairA(sh, null, [], []);
  toast('Plano A quitado. Este plano queda solo con el plano B.');
}

export async function setPairA(sh, a, lv, more) {
  a = a && P.sheets[a] ? a : null;   // null: sin plano A
  const sameA = a === (sh.aSheet || null);
  lv = a ? normEntries(P.sheets[a], lv || []) : [];
  if (!a) more = [];   // sin plano A: las plantas se conservan, así los sellos siguen en sus niveles
  if (more !== undefined) { const m = (more || []).filter(x => x.aSheet !== a && P.sheets[x.aSheet]); if (m.length) sh.aMore = m; else delete sh.aMore; }
  if (P.active !== sh.id) { sh.aSheet = a; sh.aLevels = lv; save(); renderProject(); return; }
  commitShared(); sh.aSheet = a; sh.aLevels = lv; if (a) { P.lastA = a; P.lastLv = sh.aLevels; P.lastMore = sh.aMore || null; } injectShared(sh); pathCache.clear();
  if (!sameA) { if (S.plans.A.fileId) await loadPlanFile('A', S.plans.A.fileId, S.plans.A.page); else RT.A = RT_BLANK(); }
  setupExtras(sh);
  await Promise.all(extraKeys.filter(k => S.plans[k].fileId && !altOnly.has(k)).map(k => loadPlanFile(k, S.plans[k].fileId, S.plans[k].page)));
  const made = syncLevelFloors(sh);
  if (hasAlt(sh)) { syncAltFloors(sh); if (S.aView === 'losa') await prepareAlt(); }
  if (!sameA && S.floors.some(f => !f.src)) toast('Cambió el plano A: revise la alineación de las plantas.');
  else if (made && S.floors.some(f => f.src)) toast('Se crearon las plantas de los niveles elegidos. Revise en Planos que cada una calce con el plano B.');
  renderAll(); fit(); save(); needVecInBackground();
  if (S.floors.some(f => f.pending)) { await alignPending(); renderAll(); fit(); save(); }
}

/* plano A para revisar losas (opcional), en el diálogo del plano */
function altPickerBlock(sh) {
  const has = !!(sh.aAlt && sh.aAlt.a && P.sheets[sh.aAlt.a]);
  const sel = has ? sh.aAlt : {a: sh.aSheet, lv: [], more: []};
  return `<div class="row"><span>Plano A para revisar losas</span>
    <label class="chk small" style="margin:0"><input type="checkbox" id="altOn"${has ? ' checked' : ''}> Usar otro arquitectónico para ver los pasos por losa</label>
    <div id="altBox"${has ? '' : ' hidden'}>${aPickerHtml(sel, 'alt')}</div>
    <p class="muted small" style="margin:0">Para tuberías bajo losa (sanitario, pluvial): el plano A de arriba es el de las paredes (nivel inferior); aquí elija el del mismo nivel del plano B, en el mismo orden de plantas. Con el selector de la barra de arriba se cambia entre "A: paredes" y "A: losa". Solo cambia lo que se ve.</p></div>`;
}
function wireAltPicker(r) {
  const cb = r.querySelector('#altOn'), box = r.querySelector('#altBox'); if (!cb || !box) return;
  wireAPicker(r, '.apicker.alt');
  cb.onchange = () => { box.hidden = !cb.checked; };
}
function readAltPicker(r) {
  const cb = r.querySelector('#altOn'); if (!cb || !cb.checked) return null;
  const v = readAPicker(r, '.apicker.alt'); return v && v.a ? v : null;
}

export async function sheetDialog(id) {
  const sh = P.sheets[id]; if (!sh) return;
  const pair = sh.kind === 'pair';
  const html = `<label class="row"><span>Nombre</span><input type="text" id="sdName" value="${esc(sh.name)}"></label>
    ${pair ? `<label class="row"><span>Sección</span><select id="sdLoc">${espLocOptions(sh.sec, sh.sub)}</select></label>
    <div class="row"><span>Plano A (arquitectónico)</span>${aPickerHtml({a: sh.aSheet, lv: sh.aLevels, more: sh.aMore})}</div>
    ${altPickerBlock(sh)}` :
    `<p class="muted small" style="margin:0">Planos que usan esta hoja: ${Object.values(P.sheets).filter(s => s.aSheet === id || (s.aMore || []).some(m => m.aSheet === id)).map(s => esc(s.name)).join(', ') || 'ninguno'}.</p>`}`;
  const v = await ask({title: pair ? 'Plano de instalaciones' : 'Hoja de arquitectónicos', html, wide: pair, setup: r => { wireAPicker(r); wireAltPicker(r); },
    buttons:[{label:'Cancelar', value:null}, {label:'Eliminar', value:'del', danger:true}, {label:'Guardar', value:'ok', primary:true}],
    read: (r, act) => ({act, name: r.querySelector('#sdName').value.trim(), loc: r.querySelector('#sdLoc')?.value, pick: pair ? readAPicker(r) : null, alt: pair ? readAltPicker(r) : undefined})});
  if (!v) return;
  if (v.act === 'del') return deleteSheet(id);
  if (v.name) sh.name = v.name;
  if (pair) {
    const [s, u] = v.loc.split('|'); const ok0 = catKey(sh); sh.sec = s; sh.sub = u || null; adoptCats(sh, ok0);
    const key = x => JSON.stringify([x.a, x.lv, (x.more || []).map(m => [m.aSheet, m.aLevels])]);
    const altCh = JSON.stringify(v.alt || null) !== JSON.stringify(sh.aAlt || null);
    if (altCh) { if (v.alt) sh.aAlt = v.alt; else { delete sh.aAlt; sh.state.floors.forEach(f => delete f.alt); if (sh.state.aView) sh.state.aView = 'paredes'; } }
    if (v.pick && key(v.pick) !== key({a: sh.aSheet, lv: sh.aLevels || [], more: sh.aMore || []})) await setPairA(sh, v.pick.a, v.pick.lv, v.pick.more);
    else if (altCh && P.active === sh.id) await openSheet(sh.id);
  }
  save(); renderProject(); renderTop();
}

export async function deleteSheet(id) {
  const sh = P.sheets[id]; if (!sh) return;
  if (sh.kind === 'arq') {
    const users = Object.values(P.sheets).filter(s => s.aSheet === id || (s.aMore || []).some(m => m.aSheet === id));
    if (users.length) return toast(`No se puede eliminar: la usan ${users.length} ${users.length === 1 ? 'plano' : 'planos'} como plano A. Cámbieles el arquitectónico primero.`);
  }
  const ok = await ask({title:'Eliminar', body:`Se elimina "${sh.name}" con todas sus marcas y sellos. No se puede deshacer.`, buttons:[{label:'Cancelar', value:false}, {label:'Eliminar', value:true, danger:true}]});
  if (!ok) return;
  commitShared();
  if (P.active === id) { clearExtras(); P.active = null; stateVars.S = blankState(); RT.A = RT_BLANK(); RT.B = RT_BLANK(); stateVars.undoStack = []; stateVars.redoStack = []; }
  delete P.sheets[id];
  await gcFiles(); save(); renderAll(); dirty();
  if (!P.active) showHome();
}

export function addArqPick() { $('#fileArq').click(); }

/* Se ejecuta una vez al arrancar, en el orden original (ver main.js). */
export function init() {
  $('#sheetSel').addEventListener('change', e => {
    const v = e.target.value; e.target.value = P.active || '';
    if (v === '__new') newPairDialog();
    else if (v === '__arq') addArqPick();
    else if (v === '__home') showHome();
    else if (v && v !== P.active) openSheet(v);
  });
  $('#lvlSel').addEventListener('change', e => { setViewLevel(e.target.value); e.target.classList.toggle('on', !!e.target.value); fit(); dirty(); });
  $('#aViewSel').addEventListener('change', async e => {
    S.aView = e.target.value; e.target.classList.toggle('on', S.aView === 'losa'); save();
    if (S.aView === 'losa') { toast('Cargando el plano A de losas…'); await prepareAlt(); save(); }
    renderAll(); dirty();
  });
  $('#fileB').addEventListener('change', e => { const fs = [...e.target.files]; e.target.value = ''; const t = pendingB || {}; pendingB = null; if (fs.length) addPairFiles(fs, t.sec, t.sub); });
}
