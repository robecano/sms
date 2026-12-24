// Respuestas a los SMS (solo administradores). Usa h(), api(), main… de app.js.

const DONE = { sms_off: 'Baja de SMS', inactive: 'Perfil inactivo' };
const looksLikeOptOut = (t) => /\b(baja|stop|parar|quitar|quitadme|borrar|borradme|eliminar|cancelar|no quiero|no me)\b/i.test(t);
const showPhone = (p) => (/^34\d{9}$/.test(p) ? p.slice(2).replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3') : `+${p}`);

let repliesTimer;
let repliesShown = '';
async function routeReplies(refresh) {
  clearTimeout(repliesTimer);
  if (!refresh) { repliesShown = ''; loading(); }
  const again = () => { if (me && currentView() === 'replies') repliesTimer = setTimeout(() => (document.hidden ? again() : routeReplies(true)), 10000); };
  try {
    const data = await api('/replies');
    setPending(data.pending.length);
    if (currentView() !== 'replies') return;
    again();
    const now = JSON.stringify([data.pending, data.done]);
    if (now === repliesShown) return;
    repliesShown = now;
    repliesView(data);
  } catch (e) {
    if (refresh) return again();
    main.replaceChildren(h('p', { class: 'note' }, e.message));
  }
}

function repliesView({ pending, done, inboundPath }) {
  const url = location.origin + inboundPath;
  main.replaceChildren(h('div', { class: 'editor' },
    h('h1', {}, 'Respuestas'),
    pending.length ? h('div', { class: 'replies' }, pending.map(replyCard)) : h('p', { class: 'muted' }, 'No hay respuestas pendientes.'),
    done.length ? h('section', { class: 'sms-log' }, h('h2', {}, 'Gestionadas'),
      h('div', { class: 'log' }, done.map((r) => logItem({ title: r.people || showPhone(r.phone), state: DONE[r.status], text: r.message, details: [showPhone(r.phone), fmtDate(r.handled_at), `Lo hizo ${r.handled_by}`] })))) : null,
    h('details', { class: 'setup', open: !pending.length && !done.length }, h('summary', {}, 'Cómo recibir respuestas'),
      h('p', {}, `Gratis: marca «Añadir el enlace de baja» al escribir el SMS, o comparte ${OPT_OUT_URL}. Las bajas que se pidan allí aparecen aquí, y mientras las revisas esa persona no recibe SMS.`),
      h('p', {}, 'Con coste: solo se puede responder a un número, no a un remitente con nombre. Hace falta contratar un número virtual en LabsMobile y usarlo como remitente (SMS_SENDER en Coolify).'),
      h('p', {}, 'En LabsMobile → Configuración API, pega esta dirección en «URL de recepción de mensajes». Es secreta: no la compartas.'),
      h('div', { class: 'creds' }, url),
      h('button', { class: 'btn btn-ghost', onclick: async () => { try { await navigator.clipboard.writeText(url); toast('Copiada'); } catch { toast('No se pudo copiar: selecciónala a mano'); } } }, 'Copiar dirección'))));
}

function replyCard(r) {
  const err = h('p', { class: 'error', role: 'alert', hidden: true });
  const who = h('div', { class: 'who-list' }, h('span', { class: 'spinner' }), 'Buscando en Planning Center…');
  let people = [];
  let chosen = null;
  const off = h('button', { class: 'btn', disabled: true, onclick: () => act(off, 'sms-off', null, (x) => `Baja de SMS: ${x.people.join(', ')}`) }, 'Baja de SMS');
  const full = h('button', { class: 'btn btn-ghost danger', disabled: true, onclick: () => {
    const p = people.find((x) => x.id === chosen);
    if (!p) return fail('Elige primero la persona');
    if (!confirm(`¿Pasar a INACTIVO el perfil de ${p.name}?\n\nSaldrá de sus grupos y equipos en Planning Center y no recibirá más SMS. Se puede reactivar allí, pero habría que volver a añadirlo a los grupos y equipos.`)) return;
    act(full, 'inactivate', { person: p.id }, () => `Perfil inactivo: ${p.name}`);
  } }, 'Baja completa');
  const skip = h('button', { class: 'btn btn-ghost', onclick: () => act(skip, '', null, () => 'Respuesta borrada') }, 'Ignorar');
  const fail = (msg) => { err.textContent = msg; err.hidden = false; };
  const act = async (btn, path, body, done) => {
    err.hidden = true;
    const state = [off, full, skip].map((b) => [b, b.disabled]);
    state.forEach(([b]) => { b.disabled = true; });
    try {
      const out = await api(`/replies/${r.id}${path ? `/${path}` : ''}`, { method: path ? 'POST' : 'DELETE', body: body || undefined });
      toast(done(out));
      routeReplies();
    } catch (ex) { state.forEach(([b, was]) => { b.disabled = was; }); fail(ex.message); }
  };
  api(`/replies/${r.id}/people`).then((found) => {
    people = found;
    if (people.length === 1) chosen = people[0].id;
    off.disabled = !people.length;
    full.disabled = !people.length;
    who.replaceChildren(...(people.length ? people.map((p) => h('div', { class: 'person' },
      people.length > 1 ? h('input', { type: 'radio', name: `p${r.id}`, 'aria-label': p.name, onchange: () => { chosen = p.id; } }) : null,
      h('a', { href: p.url, target: '_blank', rel: 'noopener' }, p.name), p.campus ? h('span', { class: 'muted' }, p.campus) : null,
      p.sms ? null : h('span', { class: 'pill' }, 'ya sin SMS'), p.active ? null : h('span', { class: 'pill off' }, 'inactivo')))
      : [h('span', { class: 'muted' }, 'No encuentro este móvil en Planning Center.')]));
    if (people.length > 1) who.append(h('p', { class: 'muted small' }, 'Varios perfiles comparten este móvil. «Baja de SMS» se aplica a todos; para «Baja completa», elige uno.'));
  }, (ex) => who.replaceChildren(h('span', { class: 'error' }, ex.message)));

  return h('article', { class: 'card reply' },
    h('div', { class: 'reply-head' }, h('strong', {}, showPhone(r.phone)), h('span', { class: 'muted small' }, fmtDate(r.created_at)), r.source === 'web' ? h('span', { class: 'pill off' }, 'baja pedida en la web') : looksLikeOptOut(r.message) ? h('span', { class: 'pill off' }, 'parece una baja') : null),
    h('p', { class: 'reply-text' }, r.message || (r.source === 'web' ? 'Quiere dejar de recibir SMS.' : '(vacío)')), who, err, h('div', { class: 'actions' }, off, full, skip));
}
