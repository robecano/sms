// Usuarios (solo administradores): quién puede enviar, a qué ciudad y cuántos SMS al día.

function randomPassword() {
  const abc = 'abcdefghijkmnpqrstuvwxyz23456789'; // 32 letras: sin sesgo al hacer módulo
  return [...crypto.getRandomValues(new Uint8Array(12))].map((b) => abc[b % 32]).join('').replace(/(.{4})(?=.)/g, '$1-');
}

async function routeUsers() {
  loading();
  try {
    const data = await api('/users');
    if (currentView() !== 'users') return;
    const id = location.hash.split('/')[1];
    if (id === 'new') return userEditor(data);
    const user = data.users.find((u) => String(u.id) === id);
    return user ? userEditor(data, user) : usersView(data.users);
  } catch (e) {
    main.replaceChildren(h('p', { class: 'note' }, e.message));
  }
}

function usersView(users) {
  main.replaceChildren(h('div', { class: 'editor' },
    h('h1', {}, 'Usuarios'),
    h('div', { class: 'actions users-new' }, h('a', { class: 'btn', href: '#users/new' }, 'Nuevo usuario')),
    h('div', { class: 'tablewrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Nombre', 'Email', 'Ciudad', 'SMS al día', 'Último acceso', 'Estado', ''].map((t) => h('th', { class: t === 'SMS al día' ? 'num' : null }, t)))),
      h('tbody', {}, users.map((u) => h('tr', {},
        h('td', {}, u.name || '—', u.is_admin ? h('span', { class: 'pill' }, 'admin') : null), h('td', {}, u.email), h('td', {}, u.sms_campus || 'Todas'),
        h('td', { class: 'num' }, num(u.sms_daily)), h('td', {}, fmtDate(u.last_login_at)),
        h('td', {}, h('span', { class: u.active ? 'pill ok' : 'pill off' }, u.active ? 'Activo' : 'Desactivado')),
        h('td', {}, h('a', { class: 'mini', href: `#users/${u.id}` }, 'Editar')))))))));
}

function userEditor({ campuses }, user) {
  const pw = h('input', { name: 'password', autocomplete: 'off', minlength: 8, required: !user, placeholder: user ? 'Déjala vacía para no cambiarla' : '' });
  const cities = [...new Set(['', ...campuses, user?.sms_campus || ''])];
  const admin = user?.is_admin;
  main.replaceChildren(h('div', { class: 'editor' },
    h('p', { class: 'eyebrow' }, h('a', { href: '#users' }, '← Usuarios')),
    h('h1', {}, user ? user.name || user.email : 'Nuevo usuario'),
    simpleForm(async (f) => {
      const body = { name: f.get('name'), daily: Number(f.get('daily')) };
      if (!admin) Object.assign(body, { email: f.get('email'), campus: f.get('campus'), active: f.get('active') === 'on' });
      if (!admin && f.get('password')) body.password = f.get('password');
      const saved = await api(user ? `/users/${user.id}` : '/users', { method: user ? 'PUT' : 'POST', body });
      if (body.password) return showCredentials(saved.email, body.password);
      toast('Guardado');
      location.hash = '#users';
    }, [
      h('div', { class: 'row2' },
        h('label', {}, 'Nombre', h('input', { name: 'name', value: user?.name || '', required: true })),
        h('label', {}, 'Email', h('input', { name: 'email', type: 'email', required: true, value: user?.email || '', disabled: admin }))),
      admin ? h('p', { class: 'muted small' }, 'Es el administrador: su email y su contraseña se cambian en Coolify. Puede enviar a todas las ciudades.')
        : h('label', {}, user ? 'Nueva contraseña' : 'Contraseña (mínimo 8 caracteres)',
          h('div', { class: 'inline' }, pw, h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => { pw.value = randomPassword(); } }, 'Generar'))),
      h('div', { class: 'row2' },
        admin ? null : h('label', {}, 'Ciudad a la que puede enviar', h('select', { name: 'campus' }, cities.map((c) => h('option', { value: c, selected: c === (user?.sms_campus || '') }, c || 'Todas')))),
        h('label', {}, 'Tope de SMS al día', h('input', { name: 'daily', type: 'number', min: 0, max: 100000, step: 1, required: true, value: user?.sms_daily ?? 5000 }))),
      admin ? null : h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'active', checked: user ? user.active : true }), 'Activo (puede entrar y enviar)'),
    ], [
      h('button', { class: 'btn', type: 'submit' }, user ? 'Guardar' : 'Crear usuario'),
      h('a', { class: 'btn btn-ghost', href: '#users' }, 'Cancelar'),
      user && !admin ? h('button', { class: 'btn btn-ghost danger', type: 'button', onclick: async () => {
        if (!confirm(`¿Borrar a ${user.email}? Dejará de poder entrar.`)) return;
        try { await api(`/users/${user.id}`, { method: 'DELETE' }); toast('Usuario borrado'); location.hash = '#users'; } catch (ex) { toast(ex.message); }
      } }, 'Borrar') : null,
    ])));
}

/** Los datos para pasárselos a la persona: la contraseña no se vuelve a ver */
function showCredentials(email, password) {
  const text = `Envío de SMS: ${location.origin}\nEmail: ${email}\nContraseña: ${password}`;
  main.replaceChildren(h('div', { class: 'narrow' }, h('div', { class: 'card' },
    h('h1', {}, 'Guardado'), h('p', { class: 'muted' }, 'Pásale estos datos en privado. La contraseña no se vuelve a mostrar.'),
    h('div', { class: 'creds' }, text),
    h('div', { class: 'actions' },
      h('button', { class: 'btn', onclick: async () => { try { await navigator.clipboard.writeText(text); toast('Copiado'); } catch { toast('No se pudo copiar: selecciónalo a mano'); } } }, 'Copiar'),
      h('a', { class: 'btn btn-ghost', href: '#users' }, 'Volver')))));
}
