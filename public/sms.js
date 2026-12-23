// SMS a listas de Planning Center: escribir, calcular a quién llega, confirmar y enviar.
// Usa h(), api(), main, me… de app.js y smsText de text.js.

const num = (n) => Number(n).toLocaleString('es-ES');
const SMS_KIND = { real: 'Envío', test: 'Prueba', simulated: 'Simulado' };
const SMS_STATUS = { accepted: 'Aceptado', error: 'Error', unknown: 'Sin respuesta', sending: 'Enviando' };
let smsDraft = { list: '', campus: null, text: '', strip: true, phone: '' };

async function routeSms() {
  loading();
  try {
    const [info, log] = await Promise.all([api('/sms'), api('/sms/history')]);
    if (currentView() === 'sms') smsForm(info, log);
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

function smsForm(info, log, message) {
  const err = h('p', { class: 'error', role: 'alert', hidden: true });
  const status = h('p', { role: 'status', 'aria-live': 'polite' }, message || '');
  const counter = h('span', { class: 'small', 'aria-live': 'polite' });
  const count = () => {
    const t = smsText.clean(smsDraft.text, smsDraft.strip);
    const m = smsText.measure(t);
    counter.textContent = t ? `${m.length} de ${m.max} caracteres = ${m.parts} SMS por persona${m.unicode ? ' (con tildes o emojis)' : ''}` : 'Aún no hay mensaje.';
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
  const body = () => ({ text: smsDraft.text, stripAccents: smsDraft.strip });

  const calc = (e) => {
    e.preventDefault();
    run(e.submitter, 'Leyendo Planning Center… Las listas grandes tardan un par de minutos.', async () => {
      const { id } = await api('/sms/calc', { method: 'POST', body: { ...body(), list: smsDraft.list, campus: smsDraft.campus } });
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
  const sendTest = (e) => run(e.target, 'Enviando la prueba…', async () => {
    const r = await api('/sms/test', { method: 'POST', body: { ...body(), phone: smsDraft.phone } });
    status.textContent = r.real ? 'Prueba aceptada por LabsMobile. Mira el móvil.' : 'Prueba simulada correcta. En este modo no llega ningún SMS.';
  });

  const sub = `Hoy has enviado ${num(info.used)} de ${num(info.daily)} SMS · Saldo: ${info.credits === null ? 'no disponible' : `${num(info.credits)} créditos`}`;
  main.replaceChildren(h('div', { class: 'editor' }, smsHead(info.real, sub),
    info.configured ? null : h('p', { class: 'note' }, 'Falta conectar LabsMobile: añade LABS_USER y LABS_TOKEN en Coolify.'),
    h('form', { class: 'form', onsubmit: calc },
      h('div', { class: 'row2' },
        h('label', {}, 'Lista', h('select', { required: true, onchange: (e) => { smsDraft.list = e.target.value; } },
          h('option', { value: '' }, 'Elige una lista'),
          info.lists.map((l) => h('option', { value: l.id, selected: l.id === smsDraft.list }, `${l.name}${l.total == null ? '' : ` (${num(l.total)})`}`)))),
        h('label', {}, 'Ciudad', h('select', { disabled: !info.allCampuses, onchange: (e) => { smsDraft.campus = e.target.value === '?' ? null : e.target.value; } },
          info.allCampuses ? [h('option', { value: '?' }, 'Elige una ciudad'), h('option', { value: '', selected: smsDraft.campus === '' }, 'Todas')] : null,
          info.campuses.map((c) => h('option', { value: c, selected: c === smsDraft.campus }, c))))),
      h('label', {}, 'Mensaje', h('textarea', { rows: 6, maxlength: 2000, required: true, value: smsDraft.text, oninput: (e) => { smsDraft.text = e.target.value; count(); } }), counter),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: smsDraft.strip, onchange: (e) => { smsDraft.strip = e.target.checked; count(); } }), 'Quitar tildes (caben 160 caracteres en vez de 70)'),
      h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'submit' }, 'Calcular a cuántos llega')),
      h('fieldset', {}, h('legend', {}, 'Probar antes en un móvil'),
        h('div', { class: 'inline' }, phone, h('button', { class: 'btn btn-ghost', type: 'button', onclick: sendTest }, 'Enviar prueba'))),
      err, status),
    me.is_admin ? h('div', { class: 'actions sms-mode' }, h('button', { class: 'btn btn-ghost', onclick: async () => {
      if (!confirm(info.real ? '¿Pasar a SIMULADO? Nadie podrá enviar SMS de verdad.' : '¿Pasar a REAL? Los envíos llegarán a la gente y gastarán saldo.')) return;
      try { await api('/sms/mode', { method: 'PUT', body: { real: !info.real } }); routeSms(); } catch (ex) { toast(ex.message); }
    } }, info.real ? 'Pasar a modo SIMULADO' : 'Pasar a modo REAL')) : null,
    smsLog(log)));
  count();
}

function smsReview(id, c) {
  const err = h('p', { class: 'error', role: 'alert', hidden: true });
  const s = c.stats;
  const typed = h('input', { inputmode: 'numeric', autocomplete: 'off', oninput: () => { go.disabled = typed.value.trim() !== String(c.people); } });
  const back = (msg) => { loading(); return Promise.all([api('/sms'), api('/sms/history')]).then(([i, l]) => smsForm(i, l, msg)); };
  const go = h('button', { class: 'btn', disabled: c.real, onclick: async () => {
    go.disabled = true;
    cancel.disabled = true;
    go.textContent = 'Enviando…';
    let r;
    try {
      r = await api(`/sms/calc/${id}/send`, { method: 'POST', body: { confirm: c.real ? Number(typed.value) : undefined } });
    } catch (ex) {
      // Sin respuesta de la web: puede que haya salido
      err.textContent = ex instanceof TypeError ? 'Se ha perdido la conexión. NO repitas el envío sin mirar antes «Últimos envíos».' : ex.message;
      err.hidden = false;
      go.textContent = 'No enviado: vuelve y calcula otra vez';
      cancel.disabled = false;
      return;
    }
    if (r.real) smsDraft.text = '';
    await back(r.real ? `LabsMobile ha aceptado el envío a ${num(r.people)} personas.` : `Simulación correcta para ${num(r.people)} personas. No se ha enviado ningún SMS.`);
  } }, c.real ? `Enviar a ${num(c.people)} personas` : 'Simular el envío');
  const cancel = h('button', { class: 'btn btn-ghost', onclick: () => back() }, 'Volver');
  const row = (k, v) => h('tr', {}, h('th', { scope: 'row' }, k), h('td', { class: 'wrap' }, v));
  main.replaceChildren(h('div', { class: 'editor' }, smsHead(c.real),
    h('div', { class: 'card form' },
      h('h2', {}, 'Revisa antes de enviar'),
      h('div', { class: 'tablewrap' }, h('table', {}, h('tbody', {},
        row('Lista', c.list), row('Ciudad', c.campus || 'Todas'), row('Lo recibirán', `${num(c.people)} de ${num(s.total)} personas`),
        row('SMS', `${num(c.sms)} (${c.parts} por persona)`), row('Saldo', c.credits === null ? 'No disponible' : `${num(c.credits)} créditos`),
        row('Fuera', `${num(s.otherCampus)} de otra ciudad, ${num(s.noConsent)} sin permiso, ${num(s.noMobile)} sin móvil español, ${num(s.children)} menores, ${num(s.inactive)} inactivos, ${num(s.repeated)} repetidos`)))),
      h('div', { class: 'creds' }, c.text),
      c.optOut ? null : h('p', { class: 'note' }, 'El mensaje no dice cómo darse de baja.'),
      c.real ? h('label', {}, `Para confirmar, escribe el número de personas: ${c.people}`, typed) : null,
      err, h('div', { class: 'actions' }, go, cancel))));
  scrollTo(0, 0);
}

function smsLog(log) {
  return h('section', { class: 'sms-log' }, h('h2', {}, 'Últimos envíos'),
    log.length ? h('div', { class: 'tablewrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Fecha', 'Quién', 'Tipo', 'Lista', 'SMS', 'Estado', 'Mensaje'].map((t) => h('th', { class: t === 'SMS' ? 'num' : null }, t)))),
      h('tbody', {}, log.map((s) => h('tr', {},
        h('td', {}, fmtDate(s.created_at)), h('td', {}, s.user_name), h('td', {}, SMS_KIND[s.kind]),
        h('td', {}, [s.list_name, s.list_name ? s.campus || 'Todas' : ''].filter(Boolean).join(' · ') || '—'),
        h('td', { class: 'num' }, num(s.people * s.parts)),
        h('td', { title: s.response }, SMS_STATUS[s.status]), h('td', { class: 'wrap' }, s.text)))))) : h('p', { class: 'muted' }, 'Todavía no hay ninguno.'));
}
