// SMS a listas de Planning Center: escribir, calcular a quién llega, confirmar y enviar.
// Usa h(), api(), main, me… de app.js y smsText de text.js.

const num = (n) => Number(n).toLocaleString('es-ES');
const eur = (n) => Number(n).toLocaleString('es-ES', { style: 'currency', currency: 'EUR' });
const SMS_KIND = { real: 'Envío', test: 'Prueba', simulated: 'Simulado' };
const SMS_STATUS = { accepted: 'Aceptado', error: 'No enviado', unknown: 'Sin respuesta', sending: 'Enviando' };
let smsDraft = { list: '', campus: null, text: '', strip: true, optOut: false, phone: '', later: false, when: '', csv: null, csvOk: false };
// El enlace de baja solo se añade si se marca, y se desmarca después de cada envío
const OPT_OUT_URL = 'is.gd/1baja'; // lleva a /b (también is.gd/hs_es e is.gd/bajahs)
const optOutLine = () => OPT_OUT_URL; // ya dice «baja»: no hace falta escribirlo delante
const smsBody = () => (smsDraft.optOut && smsDraft.text.trim() ? `${smsDraft.text.trim()}\n${optOutLine()}` : smsDraft.text);
const smsSent = () => Object.assign(smsDraft, { text: '', optOut: false, later: false, when: '', csv: null, csvOk: false, list: smsDraft.list === 'csv' ? '' : smsDraft.list });
/** Plantillas de partida: lo que va entre corchetes hay que rellenarlo */
const TEMPLATES = [
  ['Recordatorio del domingo', 'Hola {nombre}, te esperamos este domingo a las [hora] en [lugar]. ¡Nos vemos!'],
  ['Invitación a un evento', 'Hola {nombre}, el [día] a las [hora] tenemos [evento] en [lugar]. Más info: [enlace]'],
  ['Cambio de hora o lugar', 'Hola {nombre}, cambio importante: [evento] será el [día] a las [hora] en [lugar].'],
  ['Aviso al equipo', 'Hola {nombre}, recuerda que este domingo sirves en [equipo]. Te esperamos a las [hora]. ¡Gracias!'],
  ['Bienvenida', 'Hola {nombre}, gracias por venir a Hillsong. Nos encantaría volver a verte: [día] a las [hora] en [lugar].'],
];
/** Pide una segunda confirmación si el servidor dice que es de noche */
async function askNight(call) {
  try { return await call(false); } catch (ex) {
    if (ex.ask !== 'night') throw ex;
    if (!confirm('Es de noche (entre las 22:00 y las 8:00) y el SMS puede despertar a la gente. ¿Seguro que lo quieres a esa hora?')) throw Object.assign(new Error('No se ha enviado nada. Prográmalo para otra hora.'), { calm: true });
    return call(true);
  }
}
/** Primera celda (y la segunda, si hay nombres) de cada fila de un CSV */
async function readCsvFile(file) {
  if (file.size > 900000) throw new Error('El archivo es demasiado grande');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) throw new Error('Es un archivo de Excel o Numbers. Ábrelo y guárdalo como CSV.');
  const text = new TextDecoder(bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : 'utf-8').decode(bytes);
  const cells = text.split(/\r\n|\r|\n/).map((row) => row.split(/[;,\t]/).slice(0, 2).map((c) => c.replace(/["'=]/g, '').trim().slice(0, 60))).filter((c) => c[0]).map((c) => (c[1] ? c : c[0]));
  if (!cells.length) throw new Error('El archivo está vacío');
  return { name: file.name, cells };
}
const LATER_HELP = 'A esa hora se vuelve a leer la lista: quien se haya dado de baja no lo recibe.';
/** Casilla y fecha para programar. Sale igual al escribir y al revisar, y comparte lo elegido. */
function laterFields(onchange = () => {}) {
  const when = h('input', { type: 'datetime-local', value: smsDraft.when, required: smsDraft.later, oninput: (e) => { smsDraft.when = e.target.value; onchange(); } });
  const box = h('label', { hidden: !smsDraft.later }, 'Día y hora', when, h('span', { class: 'small muted' }, LATER_HELP));
  const check = h('input', { type: 'checkbox', checked: smsDraft.later, onchange: (e) => {
    smsDraft.later = e.target.checked;
    box.hidden = !smsDraft.later;
    when.required = smsDraft.later;
    onchange();
  } });
  return [h('label', { class: 'check' }, check, 'Programar para otro día u hora'), box];
}

/** Envíos programados e historial. Se actualiza solo: al salir, un programado pasa al historial. */
let logTimer;
let logShown = '';
async function routeLog(refresh) {
  clearTimeout(logTimer);
  if (!refresh) { logShown = ''; loading(); }
  const again = () => { if (me && currentView() === 'log') logTimer = setTimeout(() => (document.hidden ? again() : routeLog(true)), 10000); };
  try {
    const [log, plan] = await Promise.all([api('/sms/history'), api('/sms/scheduled')]);
    if (currentView() !== 'log') return;
    again();
    const now = JSON.stringify([log, plan]);
    if (now === logShown) return;
    logShown = now;
    main.replaceChildren(h('div', { class: 'editor' }, h('h1', {}, 'Programados e historial'), h('a', { class: 'btn', href: '#sms' }, 'Escribir un SMS'), smsPlan(plan), smsLog(log)));
  } catch (e) {
    if (refresh) return again();
    main.replaceChildren(h('p', { class: 'note' }, e.message));
  }
}

async function routeSms() {
  loading();
  try {
    const info = await api('/sms');
    if (currentView() === 'sms') smsForm(info);
  } catch (e) {
    main.replaceChildren(h('p', { class: 'note' }, e.message));
  }
}

function smsHead(real, sub) {
  return [
    h('h1', {}, 'Enviar SMS'),
    sub ? h('p', { class: 'muted' }, sub) : null,
    h('p', { class: 'note' }, real ? 'Modo REAL: los envíos llegan a la gente y gastan saldo.' : 'Modo SIMULADO: no se envía ningún SMS.'),
  ];
}

function smsForm(info, message) {
  const err = h('p', { class: 'error', role: 'alert', hidden: true });
  const status = h('p', { role: 'status', 'aria-live': 'polite' }, message || '');
  const counter = h('span', { class: 'small', 'aria-live': 'polite' });
  const estimate = h('p', { class: 'small muted', 'aria-live': 'polite' });
  const count = () => {
    const t = smsText.clean(smsBody(), smsDraft.strip);
    const named = smsText.hasName(t);
    const m = smsText.measure(smsText.withName(t, 'Mariajos')); // un nombre de 8 letras
    counter.textContent = t ? `${m.length} de ${m.max} caracteres = ${m.parts} SMS por persona${m.unicode ? ' (con tildes o emojis)' : ''}${named ? ', contando un nombre de 8 letras. Al revisar verás el total exacto' : ''}` : 'Aún no hay mensaje.';
    const list = info.lists.find((l) => l.id === smsDraft.list);
    const rows = smsDraft.list === 'csv' && smsDraft.csv?.cells.length;
    estimate.textContent = t && rows ? `Coste aproximado: como mucho ${eur(rows * m.parts * info.rate * info.price)} + IVA para las ${num(rows)} filas del archivo.` : t && list?.total ? `Coste aproximado: como mucho ${eur(list.total * m.parts * info.rate * info.price)} + IVA si llegara a las ${num(list.total)} personas de la lista. Al calcular verás el de tu ciudad y los que dieron permiso.` : '';
  };
  if (!info.allCampuses) smsDraft.campus = info.campuses[0];

  const run = async (button, waiting, fn) => {
    err.hidden = true;
    status.replaceChildren(h('span', { class: 'spinner' }), waiting);
    const controls = [...main.querySelectorAll('button,input,select,textarea')].filter((c) => !c.disabled);
    controls.forEach((c) => { c.disabled = true; });
    try { await fn(); } catch (ex) {
      status.textContent = '';
      err.textContent = ex.message;
      err.hidden = false;
    } finally { controls.forEach((c) => { c.disabled = false; }); }
  };
  // Corrector: cambia el texto, enseña qué ha tocado y se puede deshacer
  const area = h('textarea', { rows: 6, maxlength: 2000, required: true, value: smsDraft.text, oninput: () => { setText(area.value); fixes.replaceChildren(); } });
  const setText = (t) => { smsDraft.text = t; count(); };
  const fixes = h('div', { class: 'fixes', role: 'status', 'aria-live': 'polite' });
  const fix = async () => {
    const before = area.value;
    const partsOf = (t) => smsText.measure(smsText.withName(smsText.clean(t, smsDraft.strip), 'Mariajos')).parts;
    fixes.replaceChildren(h('span', { class: 'spinner' }), 'Corrigiendo…');
    area.readOnly = true;
    fixButton.disabled = true;
    try {
      const r = await api('/sms/correct', { method: 'POST', body: { text: before } });
      area.value = r.text;
      setText(r.text);
      fixes.replaceChildren(...[
        h('p', {}, r.changes.length ? `He cambiado ${r.changes.length === 1 ? '1 cosa' : `${r.changes.length} cosas`}:` : 'No he encontrado nada que cambiar.'),
        r.changes.length ? h('ul', {}, r.changes.map(([a, b]) => h('li', {}, h('s', {}, a), ' → ', h('strong', {}, b)))) : null,
        r.doubts.length ? h('p', {}, `Sin tocar, por si acaso: ${r.doubts.join(', ')}.`) : null,
        r.changes.length && smsDraft.strip ? h('p', {}, 'Las tildes de á, í, ó y ú se quitan al enviar, porque tienes marcado «Quitar tildes».') : null,
        partsOf(r.text) > partsOf(before) ? h('p', { class: 'error' }, 'Ojo: con los cambios el mensaje ocupa más SMS.') : null,
        r.changes.length ? h('button', { class: 'mini', type: 'button', onclick: () => { area.value = before; setText(before); fixes.replaceChildren(); } }, 'Deshacer') : null,
      ].filter(Boolean));
    } catch (ex) {
      fixes.replaceChildren(h('p', { class: 'error' }, ex.message));
    }
    area.readOnly = false;
    fixButton.disabled = false;
  };
  // {nombre}: se pone donde está el cursor
  const nameButton = h('button', { class: 'mini', type: 'button', onclick: () => {
    area.setRangeText('{nombre}', area.selectionStart, area.selectionEnd, 'end');
    setText(area.value);
    fixes.replaceChildren();
    area.focus();
  } }, 'Añadir nombre');

  // Mensajes guardados (de todo el equipo) y plantillas
  let saved = info.templates;
  const pick = h('select', { 'aria-label': 'Mensajes guardados y plantillas', onchange: () => {
    const t = pick.value.startsWith('t') ? TEMPLATES[pick.value.slice(1)][1] : saved.find((x) => String(x.id) === pick.value)?.text;
    if (t && (!area.value.trim() || area.value === t || confirm('¿Cambiar el mensaje que has escrito por este?'))) {
      area.value = t;
      setText(t);
      fixes.replaceChildren();
    }
    showDelete();
  } });
  const showDelete = () => { deleteButton.hidden = !saved.find((x) => String(x.id) === pick.value)?.mine; };
  const fillPick = (id = '') => {
    pick.replaceChildren(h('option', { value: '' }, 'Usar un mensaje guardado…'),
      saved.length ? h('optgroup', { label: 'Guardados' }, saved.map((t) => h('option', { value: t.id }, t.name))) : '',
      h('optgroup', { label: 'Plantillas' }, TEMPLATES.map(([n], i) => h('option', { value: `t${i}` }, n))));
    pick.value = String(id);
    showDelete();
  };
  const saveButton = h('button', { class: 'mini', type: 'button', onclick: async () => {
    if (!area.value.trim()) return toast('Escribe primero el mensaje');
    const name = prompt('Nombre para este mensaje. Lo verá y podrá usar todo el equipo.', saved.find((x) => String(x.id) === pick.value)?.name || '');
    if (!name?.trim()) return;
    const save = (replace) => api('/sms/templates', { method: 'POST', body: { name, text: area.value, replace } });
    try {
      try { saved = await save(false); } catch (ex) {
        if (ex.ask !== 'replace') throw ex;
        if (!confirm(`Ya hay un mensaje llamado «${name.trim()}». ¿Lo cambio por este?`)) return;
        saved = await save(true);
      }
      fillPick(saved.find((x) => x.name.toLowerCase() === name.trim().replace(/\s+/g, ' ').toLowerCase())?.id);
      toast('Mensaje guardado');
    } catch (ex) { toast(ex.message); }
  } }, 'Guardar mensaje');
  const deleteButton = h('button', { class: 'mini danger', type: 'button', hidden: true, onclick: async () => {
    if (!confirm('¿Borrar este mensaje guardado para todo el equipo?')) return;
    try { saved = await api(`/sms/templates/${pick.value}`, { method: 'DELETE' }); fillPick(); } catch (ex) { toast(ex.message); }
  } }, 'Borrar guardado');
  fillPick();

  const fixButton = h('button', { class: 'mini', type: 'button', onclick: fix }, 'Corregir texto');
  const body = () => ({ text: smsBody(), stripAccents: smsDraft.strip });

  // CSV en vez de lista
  const csvInfo = h('span', { class: 'small', role: 'status' });
  const csvShow = () => {
    const on = smsDraft.list === 'csv';
    csvBox.hidden = !on;
    cityBox.hidden = on;
    csvInfo.textContent = smsDraft.csv ? `${smsDraft.csv.name}: ${num(smsDraft.csv.cells.length)} filas leídas` : '';
  };
  const csvFile = h('input', { type: 'file', accept: '.csv,.txt,text/csv,text/plain', onchange: async () => {
    if (!csvFile.files[0]) return;
    smsDraft.csv = null;
    smsDraft.csvOk = csvOk.checked = false;
    let problem = '';
    try { smsDraft.csv = await readCsvFile(csvFile.files[0]); } catch (ex) { problem = ex.message; }
    csvShow();
    if (problem) csvInfo.textContent = problem;
    count();
  } });
  const csvOk = h('input', { type: 'checkbox', checked: smsDraft.csvOk, onchange: () => { smsDraft.csvOk = csvOk.checked; } });
  const csvBox = h('fieldset', {}, h('legend', {}, 'Archivo CSV'),
    h('label', {}, 'Una columna con un móvil español en cada fila. Si quieres usar {nombre}, pon los nombres en la segunda', csvFile, csvInfo),
    h('label', { class: 'check' }, csvOk, 'Estas personas han dado permiso para recibir SMS de la iglesia'),
    h('p', { class: 'small muted' }, 'Un CSV no dice quién ha dado permiso. Quien tenga «SMS Marketing» en No en Planning Center, o haya pedido la baja, queda fuera.'));
  const cityBox = h('label', {}, 'Ciudad', h('select', { disabled: !info.allCampuses, onchange: (e) => { smsDraft.campus = e.target.value === '?' ? null : e.target.value; } },
    info.allCampuses ? [h('option', { value: '?' }, 'Elige una ciudad'), h('option', { value: '', selected: smsDraft.campus === '' }, 'Todas')] : null,
    info.campuses.map((c) => h('option', { value: c, selected: c === smsDraft.campus }, c))));

  const calc = (e) => {
    e.preventDefault();
    const csv = smsDraft.list === 'csv';
    run(e.submitter, csv ? 'Mirando las bajas en Planning Center…' : 'Leyendo Planning Center… Las listas grandes tardan un par de minutos.', async () => {
      if (csv && !smsDraft.csv) throw new Error('Elige un archivo CSV');
      if (csv && !smsDraft.csvOk) throw new Error('Marca que estas personas han dado permiso');
      const who = csv ? { list: 'csv', phones: smsDraft.csv.cells, fileName: smsDraft.csv.name, consent: true } : { list: smsDraft.list, campus: smsDraft.campus };
      const { id } = await api('/sms/calc', { method: 'POST', body: { ...body(), ...who } });
      for (;;) {
        await new Promise((r) => setTimeout(r, 1500));
        if (currentView() !== 'sms') return;
        const c = await api(`/sms/calc/${id}`);
        if (c.state === 'error') throw new Error(c.error);
        if (c.state === 'ready') return smsReview(id, c);
      }
    });
  };
  const phone = h('input', { type: 'tel', autocomplete: 'tel', placeholder: '600 000 000', value: smsDraft.phone, oninput: (e) => { smsDraft.phone = e.target.value; } });
  // Programar la prueba: propone dentro de 3 minutos
  const pad = (n) => String(n).padStart(2, '0');
  const inMinutes = (n) => { const d = new Date(Date.now() + n * 60000); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const testWhen = h('input', { type: 'datetime-local' });
  const testBox = h('label', { hidden: true }, 'Día y hora de la prueba', testWhen);
  const testLater = h('input', { type: 'checkbox', onchange: () => {
    testBox.hidden = !testLater.checked;
    if (testLater.checked) testWhen.value = inMinutes(3);
    testButton.textContent = testLater.checked ? 'Programar prueba' : 'Enviar prueba';
  } });
  const planTest = (e) => run(e.target, 'Programando la prueba…', async () => {
    if (!testWhen.value) throw new Error('Pon el día y la hora de la prueba');
    await api('/sms/test/schedule', { method: 'POST', body: { ...body(), phone: smsDraft.phone, at: new Date(testWhen.value).toISOString() } });
    toast(info.real ? 'Prueba programada' : 'Prueba programada (simulada: no llegará ningún SMS)');
    location.hash = '#log';
  });
  const testButton = h('button', { class: 'btn btn-ghost', type: 'button', onclick: (e) => (testLater.checked ? planTest(e) : sendTest(e)) }, 'Enviar prueba');
  const sendTest = (e) => run(e.target, 'Enviando la prueba…', async () => {
    const r = await api('/sms/test', { method: 'POST', body: { ...body(), phone: smsDraft.phone } });
    status.textContent = r.real ? 'Prueba aceptada por LabsMobile. Mira el móvil.' : 'Prueba simulada correcta. En este modo no llega ningún SMS.';
  });

  const sub = `Hoy has enviado ${num(info.used)} de ${num(info.daily)} SMS · Saldo: ${info.credits === null ? 'no disponible' : `${num(info.credits)} créditos`}`;
  main.replaceChildren(h('div', { class: 'editor' }, smsHead(info.real, sub),
    info.notices?.length ? h('ul', { class: 'alerts' }, info.notices.map((n) => h('li', {}, n.text, n.view === 'sms' ? null : [' ', h('a', { href: `#${n.view}` }, 'Ver')]))) : null,
    info.configured ? null : h('p', { class: 'note' }, 'Falta conectar LabsMobile: añade LABS_USER y LABS_TOKEN en Coolify.'),
    h('form', { class: 'form', onsubmit: calc },
      h('div', { class: 'row2' },
        h('label', {}, 'Lista', h('select', { required: true, onchange: (e) => { smsDraft.list = e.target.value; csvShow(); count(); } },
          h('option', { value: '' }, 'Elige una lista'),
          info.allCampuses ? h('option', { value: 'csv', selected: smsDraft.list === 'csv' }, 'Importar un archivo CSV…') : null,
          info.lists.map((l) => h('option', { value: l.id, selected: l.id === smsDraft.list }, `${l.name}${l.total == null ? '' : ` (${num(l.total)})`}`)))),
        cityBox),
      csvBox,
      h('div', { class: 'saved' }, pick, saveButton, deleteButton),
      h('label', {}, 'Mensaje', area, counter),
      h('div', { class: 'fix' }, nameButton, fixButton, h('span', { class: 'small muted' }, 'Opcional. Usa ', h('a', { href: 'https://languagetool.org', target: '_blank', rel: 'noopener' }, 'LanguageTool'), ': el texto se envía a ese servicio; no pongas datos personales.')),
      fixes,
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: smsDraft.strip, onchange: (e) => { smsDraft.strip = e.target.checked; count(); } }), 'Quitar tildes (caben 160 caracteres en vez de 70)'),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: smsDraft.optOut, onchange: (e) => { smsDraft.optOut = e.target.checked; count(); } }), `Añadir el enlace de baja («${optOutLine()}», ${optOutLine().length + 1} caracteres)`),
      laterFields(),
      estimate,
      h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'submit' }, 'Siguiente: revisar y enviar')),
      h('p', { class: 'small muted' }, 'Aún no se envía nada: primero verás a cuántos llega y cuánto cuesta. El botón de enviar o programar está en ese paso.'),
      h('fieldset', {}, h('legend', {}, 'Probar antes en un móvil'),
        h('div', { class: 'inline' }, phone, testButton),
        h('label', { class: 'check' }, testLater, 'Programar la prueba'), testBox),
      err, status),
    me.is_admin ? h('div', { class: 'actions sms-mode' }, h('button', { class: 'btn btn-ghost', onclick: async () => {
      if (!confirm(info.real ? '¿Pasar a SIMULADO? Nadie podrá enviar SMS de verdad y los envíos reales programados no saldrán.' : '¿Pasar a REAL? Los envíos llegarán a la gente y gastarán saldo.')) return;
      try { await api('/sms/mode', { method: 'PUT', body: { real: !info.real } }); routeSms(); } catch (ex) { toast(ex.message); }
    } }, info.real ? 'Pasar a modo SIMULADO' : 'Pasar a modo REAL'),
    h('button', { class: 'btn btn-ghost', onclick: async () => {
      const v = prompt('Precio de cada crédito de LabsMobile, en euros y sin IVA. Está en tu última recarga: importe dividido entre créditos.', String(info.price).replace('.', ','));
      if (v === null) return;
      try { await api('/sms/price', { method: 'PUT', body: { eur: Number(v.trim().replace(',', '.')) } }); routeSms(); } catch (ex) { toast(ex.message); }
    } }, `Precio por crédito: ${String(info.price).replace('.', ',')} €`),
    h('button', { class: 'btn btn-ghost', onclick: async () => {
      const to = prompt(info.alerts.ready ? 'Email para los avisos de bajas, envíos programados que no salen y poco saldo.' : 'Email para los avisos. Ojo: aún no se puede enviar email, faltan los datos SMTP en Coolify.', info.alerts.email);
      if (to === null) return;
      try {
        const r = await api('/sms/alerts', { method: 'PUT', body: { email: to } });
        toast(r.sent ? `Email de prueba enviado a ${r.email}` : 'Guardado. Faltan los datos SMTP en Coolify.');
        routeSms();
      } catch (ex) { toast(ex.message); }
    } }, info.alerts.ready ? `Avisos por email: ${info.alerts.email}` : 'Avisos por email: sin configurar')) : null));
  csvShow();
  count();
}

function smsReview(id, c) {
  const err = h('p', { class: 'error', role: 'alert', hidden: true });
  const s = c.stats;
  const typed = h('input', { inputmode: 'numeric', autocomplete: 'off', oninput: () => refresh() });
  const label = () => (smsDraft.later ? 'Programar el envío' : c.real ? `Enviar a ${num(c.people)} personas` : 'Simular el envío');
  const refresh = () => {
    go.textContent = label();
    go.disabled = (c.real && typed.value.trim() !== String(c.people)) || (smsDraft.later && !smsDraft.when);
  };
  const back = (msg) => { loading(); return api('/sms').then((i) => smsForm(i, msg)); };
  const go = h('button', { class: 'btn', disabled: c.real || (smsDraft.later && !smsDraft.when), onclick: async () => {
    go.disabled = true;
    cancel.disabled = true;
    const confirmed = c.real ? Number(typed.value) : undefined;
    if (smsDraft.later) {
      const at = new Date(smsDraft.when);
      err.hidden = true;
      try {
        await askNight((night) => api(`/sms/calc/${id}/schedule`, { method: 'POST', body: { confirm: confirmed, at: at.toISOString(), night } }));
      } catch (ex) {
        err.textContent = ex.message;
        err.hidden = false;
        cancel.disabled = false;
        return refresh();
      }
      smsSent();
      toast('Envío programado');
      location.hash = '#log';
      return null;
    }
    go.textContent = 'Enviando…';
    let r;
    try {
      r = await askNight((night) => api(`/sms/calc/${id}/send`, { method: 'POST', body: { confirm: confirmed, night } }));
    } catch (ex) {
      if (ex.calm) {
        err.textContent = ex.message;
        err.hidden = false;
        cancel.disabled = false;
        return refresh();
      }
      // Sin respuesta de la web: puede que haya salido
      err.textContent = ex instanceof TypeError ? 'Se ha perdido la conexión. NO repitas el envío sin mirar antes «Programados e historial».' : ex.message;
      err.hidden = false;
      go.textContent = 'No enviado: vuelve y calcula otra vez';
      cancel.disabled = false;
      return;
    }
    if (r.real) smsSent();
    await back(r.real ? `LabsMobile ha aceptado el envío a ${num(r.people)} personas.` : `Simulación correcta para ${num(r.people)} personas. No se ha enviado ningún SMS.`);
  } }, label());
  const cancel = h('button', { class: 'btn btn-ghost', onclick: () => back() }, 'Volver');
  const row = (k, v) => h('tr', {}, h('th', { scope: 'row' }, k), h('td', { class: 'wrap' }, v));
  main.replaceChildren(h('div', { class: 'editor' }, smsHead(c.real),
    h('div', { class: 'card form' },
      h('h2', {}, 'Revisa antes de enviar'),
      h('div', { class: 'tablewrap' }, h('table', {}, h('tbody', {},
        row('Lista', c.list), s.csv ? null : row('Ciudad', c.campus || 'Todas'), row('Lo recibirán', `${num(c.people)} de ${num(s.total)} ${s.csv ? 'filas' : 'personas'}`),
        row('SMS', c.longer ? `${num(c.sms)}: ${c.parts} por persona, y uno más para ${num(c.longer)} con nombre largo` : `${num(c.sms)} (${c.parts} por persona)`), smsText.hasName(c.text) ? row('Nombre', c.unnamed ? `${num(c.unnamed)} sin nombre o con el móvil compartido: leerán «${smsText.NO_NAME}»` : 'Todos tienen nombre') : null, row('Coste aproximado', `${eur(c.cost.eur)} + IVA (${num(c.cost.credits)} créditos)`), row('Saldo', c.credits === null ? 'No disponible' : `${num(c.credits)} créditos${c.credits < c.cost.credits ? `: faltan ${num(c.cost.credits - c.credits)}` : ''}`),
        row('Fuera', s.csv ? `${num(s.off)} de baja, ${num(s.repeated)} repetidos, ${num(s.invalid)} que no son un móvil español${s.examples.length ? ` (por ejemplo: ${s.examples.join(', ')})` : ''}` : `${num(s.otherCampus)} de otra ciudad, ${num(s.noConsent)} sin permiso, ${num(s.noMobile)} sin móvil español, ${num(s.children)} menores, ${num(s.inactive)} inactivos, ${num(s.repeated)} repetidos${s.asked ? `, ${num(s.asked)} con la baja pedida` : ''}`)))),
      h('div', { class: 'creds' }, c.text),
      laterFields(() => refresh()),
      c.real ? h('label', {}, `Para confirmar, escribe el número de personas: ${c.people}`, typed) : null,
      err, h('div', { class: 'actions' }, go, cancel))));
  scrollTo(0, 0);
}

const smsWhere = (s) => [s.list_name, s.list_name && !s.list_name.startsWith('CSV: ') ? s.campus || 'Todas' : ''].filter(Boolean).join(' · ') || '—';
const smsDelete = (path, question) => h('button', { class: 'mini danger', onclick: async (e) => {
  if (!confirm(question)) return;
  e.target.disabled = true;
  try { await api(path, { method: 'DELETE' }); } catch (ex) { toast(ex.message); }
  routeLog();
} }, 'Borrar');

/** Una fila que se adapta al ancho: título y estado arriba, texto, detalles y botón */
const logItem = ({ title, state, bad, text, details, action, extra }) => h('article', { class: 'log-item' },
  h('div', { class: 'log-body' },
    h('div', { class: 'reply-head' }, h('strong', {}, title), h('span', { class: `pill ${bad ? 'off' : ''}` }, state)),
    text ? h('p', { class: 'log-text' }, text) : null,
    h('p', { class: 'muted small' }, details.filter(Boolean).join(' · ')), extra),
  action);
const smsCount = (s) => `${num(s.sms)} SMS`;
/** Entregas que ha confirmado LabsMobile, de momento */
const smsDelivery = (s) => {
  if (!s.delivered && !s.failed) return '';
  const wait = s.people - s.delivered - s.failed;
  return `${num(s.delivered)} entregados${s.failed ? `, ${num(s.failed)} no entregados` : ''}${wait > 0 ? `, ${num(wait)} sin confirmar` : ''}`;
};
const smsFailed = (s) => {
  const box = h('div', {});
  return [h('button', { class: 'mini', onclick: async (e) => {
    e.target.disabled = true;
    try {
      const rows = await api(`/sms/history/${s.id}/failed`);
      box.replaceChildren(rows.length ? h('ul', { class: 'failed' }, rows.map((r) => h('li', {}, showPhone(r.phone), r.detail ? ` · ${SMS_FAIL[r.detail] || r.detail}` : ''))) : h('p', { class: 'small muted' }, 'Los números se borran a los 30 días.'));
      e.target.remove();
    } catch (ex) { toast(ex.message); e.target.disabled = false; }
  } }, 'Ver a quién no ha llegado'), box];
};
const SMS_FAIL = { BLOCKED: 'bloqueado', EXPIRED: 'apagado o sin cobertura demasiado tiempo', REJECTD: 'rechazado por el operador', UNDELIV: 'no se pudo entregar: puede que el número no exista', UNKNOWN: 'motivo desconocido' };

function smsPlan(plan) {
  const state = (s) => (s.error ? `Se reintentará: ${s.error}` : s.status === 'working' ? 'Preparando' : 'Programado');
  const date = (ms) => new Date(ms).toLocaleString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  return h('section', { class: 'sms-log' }, h('h2', {}, 'Envíos programados'),
    plan.length ? h('div', { class: 'log' }, plan.map((s) => logItem({
      title: date(s.send_at), state: state(s), bad: !!s.error, text: s.text,
      details: [s.phone ? `Prueba al ${showPhone(s.phone)}` : smsWhere(s), smsCount(s), s.real ? `${eur(s.cost)} + IVA aprox.` : 'Simulado', s.user_name],
      action: smsDelete(`/sms/scheduled/${s.id}`, '¿Borrar este envío programado? No saldrá.'),
    }))) : h('p', { class: 'muted' }, 'No hay ninguno.'));
}

function smsLog(log) {
  return h('section', { class: 'sms-log' }, h('h2', {}, 'Últimos envíos'),
    log.length ? h('div', { class: 'log' }, log.map((s) => logItem({
      title: `${SMS_KIND[s.kind]} · ${fmtDate(s.created_at)}`, state: (s.status === 'accepted' && smsDelivery(s)) || SMS_STATUS[s.status], extra: s.failed ? smsFailed(s) : null, bad: s.status === 'error' || s.status === 'unknown', text: s.text,
      details: [s.list_name && smsWhere(s), smsCount(s), s.cost == null ? '' : `${eur(s.cost)} + IVA aprox.`, s.user_name, s.status === 'error' && s.response],
      action: s.status === 'sending' ? null : smsDelete(`/sms/history/${s.id}`, '¿Borrar este envío del historial? En LabsMobile seguirá constando.'),
    }))) : h('p', { class: 'muted' }, 'Todavía no hay ninguno.'));
}
