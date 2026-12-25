const $ = (s, r = document) => r.querySelector(s);
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else if (k === 'selected') el.selected = !!v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}
function toast(msg) {
  const t = h('div', { class: 'toast', role: 'status' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), 2500);
}
/** Fecha de la base de datos (UTC, sin zona) en hora local */
const fmtDate = (s) => (s ? new Date(s.replace(' ', 'T') + 'Z').toLocaleString('es-ES', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');

async function api(path, opts = {}) {
  const res = await fetch('/api' + path, { method: opts.method || 'GET', headers: opts.body ? { 'Content-Type': 'application/json' } : {}, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && path !== '/login') return showLogin(), new Promise(() => {});
    throw Object.assign(new Error(out.error || 'Error'), { ask: out.ask });
  }
  return out;
}

const root = $('#root');
let me = null;
let main;
const loading = () => main.replaceChildren(h('div', { class: 'empty' }, h('span', { class: 'spinner' }), 'Cargando…'));

/** Formulario con su aviso de error y el botón bloqueado mientras se envía */
function simpleForm(onsave, kids, buttons) {
  const err = h('p', { class: 'error', role: 'alert', hidden: true });
  return h('form', { class: 'form', onsubmit: async (e) => {
    e.preventDefault();
    const btn = $('button[type=submit]', e.target);
    if (btn.disabled) return;
    btn.disabled = true;
    err.hidden = true;
    try { await onsave(new FormData(e.target)); } catch (ex) { err.textContent = ex.message; err.hidden = false; } finally { btn.disabled = false; }
  } }, kids, err, h('div', { class: 'actions' }, buttons));
}

function showLogin() {
  me = null;
  root.replaceChildren(h('div', { class: 'login' }, h('div', { class: 'card' },
    h('p', { class: 'eyebrow' }, 'Hillsong España'),
    h('h1', {}, 'SMS'), h('p', { class: 'muted' }, 'Entra con tu email y tu contraseña.'),
    simpleForm(async (f) => { me = await api('/login', { method: 'POST', body: { email: f.get('email'), password: f.get('password') } }); shell(); route(); }, [
      h('label', {}, 'Email', h('input', { name: 'email', type: 'email', required: true, autocomplete: 'username' })),
      h('label', {}, 'Contraseña', h('input', { name: 'password', type: 'password', required: true, autocomplete: 'current-password' })),
    ], h('button', { class: 'btn', type: 'submit' }, 'Entrar')))));
}

function shell() {
  main = h('main', { class: 'main' });
  const link = (view, text) => h('a', { href: `#${view}`, 'data-view': view }, text);
  root.replaceChildren(
    h('header', { class: 'nav' },
      h('div', { class: 'who' }, h('a', { class: 'brand', href: '#sms' }, 'SMS ', h('span', {}, '· Hillsong')),
        h('nav', { class: 'links' }, link('sms', 'Enviar'), link('log', 'Programados'), link('templates', 'Plantillas'), me.is_admin ? [link('replies', 'Respuestas'), link('users', 'Usuarios')] : null, me.super ? null : link('password', 'Contraseña'))),
      h('div', { class: 'who' }, h('span', { class: 'email' }, me.email),
        h('button', { class: 'btn btn-ghost', onclick: async () => { await api('/logout', { method: 'POST' }); showLogin(); } }, 'Salir'))),
    main);
  setPending(me.pending);
}
/** Número de respuestas sin gestionar, en el menú */
function setPending(n) {
  const a = $('.links a[data-view=replies]');
  if (a) a.replaceChildren('Respuestas', n ? h('span', { class: 'badge' }, n) : '');
}

function showPassword() {
  main.replaceChildren(h('div', { class: 'narrow' }, h('div', { class: 'card' },
    h('h1', {}, 'Cambiar contraseña'),
    h('p', { class: 'muted' }, 'Al cambiarla se cierra la sesión en tus otros dispositivos.'),
    simpleForm(async (f) => {
      if (f.get('next') !== f.get('again')) throw new Error('Las contraseñas nuevas no coinciden');
      await api('/me/password', { method: 'POST', body: { current: f.get('current'), next: f.get('next') } });
      toast('Contraseña cambiada');
      location.hash = '#sms';
    }, [
      h('label', {}, 'Contraseña actual', h('input', { name: 'current', type: 'password', required: true, autocomplete: 'current-password' })),
      h('label', {}, 'Nueva contraseña (mínimo 8 caracteres)', h('input', { name: 'next', type: 'password', required: true, minlength: 8, autocomplete: 'new-password' })),
      h('label', {}, 'Repite la nueva', h('input', { name: 'again', type: 'password', required: true, minlength: 8, autocomplete: 'new-password' })),
    ], h('button', { class: 'btn', type: 'submit' }, 'Guardar')))));
}

const currentView = () => {
  const v = location.hash.slice(1).split('/')[0];
  return ((v === 'users' || v === 'replies') && me?.is_admin) || v === 'log' || v === 'templates' || (v === 'password' && !me?.super) ? v : 'sms';
};
function route() {
  if (!me) return;
  const view = currentView();
  for (const a of document.querySelectorAll('.links a')) a.classList.toggle('on', a.dataset.view === view);
  if (view === 'users') return routeUsers();
  if (view === 'replies') return routeReplies();
  if (view === 'log') return routeLog();
  if (view === 'templates') return routeTemplates();
  if (view === 'password') return showPassword();
  return routeSms();
}
window.addEventListener('hashchange', route);
api('/me').then((user) => { me = user; shell(); route(); }, (e) => root.replaceChildren(h('p', { class: 'note' }, e.message)));
