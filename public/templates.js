// Plantillas del equipo: crear, editar, duplicar, borrar y usar.
async function routeTemplates() {
  loading();
  try {
    const list = await api('/sms/templates');
    if (currentView() !== 'templates') return;
    const [, id, from] = location.hash.split('/');
    if (id === 'new') return templateEditor(null, list.find((t) => String(t.id) === from));
    const t = list.find((x) => String(x.id) === id);
    return t?.mine ? templateEditor(t) : templatesView(list);
  } catch (e) {
    main.replaceChildren(h('p', { class: 'note' }, e.message));
  }
}

function useTemplate(t) {
  if (smsDraft.text.trim() && smsDraft.text !== t.text && !confirm('¿Cambiar el mensaje que tienes a medias en «Enviar» por esta plantilla?')) return;
  smsDraft.text = t.text;
  location.hash = '#sms';
}

function templatesView(list) {
  main.replaceChildren(h('div', { class: 'editor' },
    h('h1', {}, 'Plantillas'),
    h('p', { class: 'muted' }, 'Las ve y las usa todo el equipo. {nombre} se cambia por el nombre de cada persona, y lo que va entre corchetes, como [hora], se rellena antes de enviar.'),
    h('div', { class: 'actions' }, h('a', { class: 'btn', href: '#templates/new' }, 'Nueva plantilla')),
    list.length ? h('div', { class: 'log templates' }, list.map((t) => h('article', { class: 'log-item' }, h('div', { class: 'log-body' },
      h('strong', {}, t.name), h('p', { class: 'log-text' }, t.text),
      h('div', { class: 'actions' },
        h('button', { class: 'mini', onclick: () => useTemplate(t) }, 'Usar'),
        t.mine ? h('a', { class: 'mini', href: `#templates/${t.id}` }, 'Editar') : null,
        h('a', { class: 'mini', href: `#templates/new/${t.id}` }, 'Duplicar'),
        t.mine ? h('button', { class: 'mini danger', onclick: () => removeTemplate(t) }, 'Borrar') : null))))) : h('p', { class: 'muted' }, 'No hay ninguna.')));
}

async function removeTemplate(t) {
  if (!confirm(`¿Borrar la plantilla «${t.name}» para todo el equipo? No se puede deshacer.`)) return;
  try { await api(`/sms/templates/${t.id}`, { method: 'DELETE' }); toast('Plantilla borrada'); } catch (ex) { toast(ex.message); }
  if (location.hash === '#templates') routeTemplates(); else location.hash = '#templates';
}

function templateEditor(t, copy) {
  const counter = h('span', { class: 'small' });
  const area = h('textarea', { name: 'text', rows: 6, maxlength: 2000, required: true, value: (t || copy)?.text || '', oninput: () => count() });
  const count = () => {
    const text = smsText.clean(area.value, true);
    const m = smsText.measure(smsText.withName(text, 'Mariajos'));
    counter.textContent = text ? `${m.length} de ${m.max} caracteres = ${m.parts} SMS, sin tildes${smsText.hasName(text) ? ' y con un nombre de 8 letras' : ''}` : '';
  };
  main.replaceChildren(h('div', { class: 'editor' },
    h('p', { class: 'eyebrow' }, h('a', { href: '#templates' }, '← Plantillas')),
    h('h1', {}, t ? 'Editar plantilla' : 'Nueva plantilla'),
    simpleForm(async (f) => {
      await api(t ? `/sms/templates/${t.id}` : '/sms/templates', { method: t ? 'PUT' : 'POST', body: { name: f.get('name'), text: f.get('text') } });
      toast('Plantilla guardada');
      location.hash = '#templates';
    }, [
      h('label', {}, 'Nombre', h('input', { name: 'name', required: true, maxlength: 60, value: t ? t.name : copy ? `${copy.name.slice(0, 50)} (copia)` : '' })),
      h('label', {}, 'Mensaje', area, counter),
      h('div', {}, h('button', { class: 'mini', type: 'button', onclick: () => { area.setRangeText('{nombre}', area.selectionStart, area.selectionEnd, 'end'); count(); area.focus(); } }, 'Añadir nombre')),
    ], [
      h('button', { class: 'btn', type: 'submit' }, 'Guardar'),
      h('a', { class: 'btn btn-ghost', href: '#templates' }, 'Cancelar'),
      t ? h('button', { class: 'btn btn-ghost danger', type: 'button', onclick: () => removeTemplate(t) }, 'Borrar') : null,
    ])));
  count();
}
