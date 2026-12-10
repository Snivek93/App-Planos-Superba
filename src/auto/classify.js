/* Modo automático: a partir de la carpeta y el nombre de cada archivo se propone qué es (arquitectónico,
   plano de instalaciones o algo que no se usa), en qué sección y subsección va y de qué nivel es.
   Es solo una propuesta: el usuario la revisa antes de calcular. Sin pantalla. */
const clean = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();

/* [patrón sobre carpeta o nombre, sección, subsección, bajo losa, ductos] — de lo más específico a lo general */
const SUBS = [
  [/PLUVIAL/, 'mec', 'Pluvial', true],
  [/RESIDUAL|SANITARI|NEGRAS|SERVIDAS|DRENAJE/, 'mec', 'Sanitario', true],
  [/CALIENTE/, 'mec', 'Agua caliente'],
  [/POTABLE|AGUA FRIA/, 'mec', 'Agua potable'],
  [/GASES? MED|OXIGENO/, 'mec', 'Gases médicos'],
  [/COMBUSTIBLE|GAS LP|\bGLP\b/, 'mec', 'Combustible'],
  [/REFRIGERA/, 'mec', 'Refrigeración'],
  [/EQUIPOS? MECANICOS?/, 'ele', 'Equipos mecánicos'],
  [/EXTRACCION|VENTILACION|INYECCION/, 'mec', 'Extracción', false, true],
  [/SALIDAS? (DE )?AIRE|ALIMENTACION.*AIRE/, 'ele', 'Aire acondicionado'],
  [/AIRES? ACONDICIONADO|CLIMATIZA|\bHVAC\b|DUCTOS?\b/, null, 'Aire acondicionado', false, true],
  [/ROCIADOR|SUPRESION|CONTRA ?INCENDIO|\bSCI\b/, 'inc', ''],
  [/DETECCION|ALARMA/, 'ele', 'Detección de incendio'],
  [/INCENDIO/, null, 'Incendio'],
  [/ILUMINA|LUMINARIA|ALUMBRADO|(?:^|\/ )\d*\.? ?IL\b/, 'ele', 'Iluminación'],
  [/TOMACORRIENTE|\bTOMAS\b/, 'ele', 'Tomacorrientes'],
  [/SALIDAS? ESPECIAL/, 'ele', 'Salidas especiales'],
  [/PUESTA A TIERRA|\bTIERRAS?\b|PARARRAYO/, 'ele', 'Puesta a tierra'],
  [/CANASTA|BANDEJA|ESCALERILLA/, 'ele', 'Canastas'],
  [/TELECOM/, 'ele', 'Telecomunicaciones'],
  [/ESTRUCTURADO|\bDATOS\b|\bVOZ\b|\bRED\b/, 'ele', 'Cableado estructurado'],
  [/SONIDO|VOCEO|\bAUDIO\b/, 'ele', 'Sonido'],
  [/CAMARA|CCTV/, 'ele', 'CCTV'],
  [/CONTROL.{0,4}ACCESO/, 'ele', 'Control de accesos'],
  [/\bROBO\b|INTRUSION/, 'ele', 'Robo'],
  [/\bTV\b|TELEVISION/, 'ele', 'TV'],
  [/\bBAS\b|\bBMS\b|AUTOMATIZA/, null, 'BAS'],
  [/CANALIZA|ACOMETIDA|ALIMENTADOR/, 'ele', 'Canalización'],
];
const SKIP = /DETALLE|DIAGRAMA|UNIFILAR|TABLERO|\bTABLAS?\b|CUADRO|\bNOTAS\b|SIMBOLOG|ISOMETR|ELEVACION|\bCORTES?\b|\bSECCIONES\b|FACHADA|PORTADA|INDICE|ESPECIFICAC|CORRIDAS|ESQUEMA|-D[EI](?:-|\d|$)|-D-\d/;

export function levelOf(name) {
  const s = clean(name);
  // N1, NIVEL 2, PISO 3… y también N100, N200 (niveles numerados de cien en cien)
  let m = s.match(/(?:^|[^A-Z0-9])(?:N|NIVEL|PISO|LEVEL)[-_ .]?(\d)00(?![0-9A-Z])/);
  if (m) return 'N' + (+m[1]);
  m = s.match(/(?:^|[^A-Z0-9])(?:N|NIVEL|PISO|LEVEL|L)[-_ .]?(\d{1,2})(?![0-9A-Z])/);
  if (m) return 'N' + (+m[1]);
  m = s.match(/(?:^|[^A-Z0-9])(?:S|SOTANO)[-_ .]?(\d)(?:00)?(?![0-9A-Z])/);
  if (m) return 'S' + (+m[1]);
  if (/SOTANO/.test(s)) return 'S1';
  if (/PLANTA BAJA|(?:^|[^A-Z])PB(?![A-Z])/.test(s)) return 'N1';
  if (/AZOTEA|TECHO|CUBIERTA/.test(s)) return 'TE';
  return '';
}
/* todos los niveles del nombre ("CANALIZACIONES N100 Y N200" → N1, N2) */
export function levelsOf(name) {
  const s = clean(name), out = [];
  const re = /(?:^|[^A-Z0-9])(?:(N|NIVEL|PISO|LEVEL)|(S|SOTANO))[-_ .]?(\d{1,3})(?![0-9A-Z])/g;
  let m;
  while ((m = re.exec(s))) {
    let n = +m[3]; if (n >= 100 && n % 100 === 0) n /= 100; else if (n > 60) continue;
    const lv = (m[1] ? 'N' : 'S') + n; if (!out.includes(lv)) out.push(lv);
    re.lastIndex = m.index + 1;
  }
  if (!out.length) { const l = levelOf(name); if (l) out.push(l); }
  return out;
}
/* niveles escritos a mano en la tabla: "N1, N2", "N1 y N2" */
export function parseLevelsText(t) {
  return [...new Set(String(t || '').toUpperCase().split(/[\s,;\/]+|\bY\b/).map(x => x.trim()).filter(x => /^([NS]\d{1,2}|TE)$/.test(x)))];
}
/* nombre de carpeta sin el número de orden: "05.TOMACORRIENTES" → "Tomacorrientes" */
function folderTitle(f) {
  const t = String(f || '').replace(/^\s*\d+\s*[.\-_)]\s*/, '').replace(/[_]+/g, ' ').trim();
  return t ? t[0].toUpperCase() + t.slice(1).toLowerCase() : '';
}
/* path: "carpeta/subcarpeta/archivo.pdf" (o solo el nombre). Devuelve
   {kind: 'arq' | 'ins' | 'skip', sec: 'ele' | 'mec' | 'inc' | '', sub, below, duct, level, why} */
export function classify(path) {
  const parts = String(path).split('/').filter(Boolean), file = parts.pop() || '', base = file.replace(/\.[^.]+$/, '');
  const F = clean(parts.join(' / ')), N = clean(base), all = F + ' / ' + N;
  const lvs = levelsOf(base).length ? levelsOf(base) : levelsOf(parts[parts.length - 1] || '');
  const out = {kind: 'ins', sec: '', sub: '', below: false, duct: false, level: lvs[0] || '', levels: lvs, why: ''};
  // disciplina: por la carpeta o por la letra del código de lámina (…-A-…, …-E-…, …-M-…)
  // código de lámina: "…-E-LA432", "E-101", "MI-104", "1A1-101", "T-201"
  const code = (N.match(/(?:^|[- ])([AEMSP])[- ](?:LA|L|PL)?[- ]?\d{2,4}/) || N.match(/^\d?([AEMSPTH])[A-Z0-9]?[- ]\d{2,4}/) || [])[1] || '';
  let disc = /ARQUITECT|\bARQ\b/.test(F) ? 'arq' : /ELECTRIC|\bELEC\b/.test(F) ? 'ele' : /MECANIC|\bMEC\b|PLOMERIA|HIDRAULIC|SANITARI/.test(F) ? 'mec' : /ESTRUCTURA/.test(F) ? 'est' : '';
  if (!disc) disc = {A: 'arq', E: 'ele', M: 'mec', P: 'mec', H: 'mec', T: 'ele', S: 'est'}[code] || '';
  if (!disc && /ARQUITECT|\bARQ\b|PLANTA ARQ|DISTRIBUCION/.test(N)) disc = 'arq';
  if (disc === 'est') { out.kind = 'skip'; out.why = 'estructural'; return out; }
  if (disc === 'arq') {
    out.kind = SKIP.test(N) ? 'skip' : 'arq'; out.why = out.kind === 'skip' ? 'no es planta' : '';
    return out;
  }
  const hit = SUBS.find(r => r[0].test(F)) || SUBS.find(r => r[0].test(N));
  if (hit) { out.sec = hit[1] || disc; out.sub = hit[2]; out.below = !!hit[3]; out.duct = !!hit[4] && (hit[1] || disc) !== 'ele'; }
  else out.sec = disc;
  // la subsección toma el nombre de la carpeta si la hay (así queda como en los planos)
  const folder = folderTitle(parts[parts.length - 1]);
  if (folder && parts.length >= 2 && !/^(ELECTRIC|MECANIC|ARQUITECT|PLANOS?)\w*([ _]\d+)?$/.test(clean(folder)) && out.sec !== 'inc') out.sub = hit && hit[2] && folder.split(/\s+/).length > 3 ? hit[2] : folder;
  if (out.sec === 'mec' && out.sub === 'Incendio') { out.sec = 'inc'; out.sub = ''; }
  if (out.sec === 'ele' && out.sub === 'Incendio') out.sub = 'Detección de incendio';
  if (!out.sec) out.sec = 'ele';
  if (SKIP.test(N)) { out.kind = 'skip'; out.why = 'no es planta (detalle, diagrama o tabla)'; }
  return out;
}
