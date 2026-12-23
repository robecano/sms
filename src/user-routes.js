const express = require('express');
const config = require('./config');
const { db } = require('./db');
const auth = require('./auth');
const sms = require('./sms');

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const get = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id));

const out = (u) => ({
  id: u.id, email: u.email, name: u.name, is_admin: !!u.is_admin, super: !!u.is_admin && u.email === config.adminEmail,
  active: !!u.active, sms_campus: u.sms_campus, sms_daily: u.sms_daily, last_login_at: u.last_login_at,
});

/** Datos que llegan del panel; lo que no venga se queda como estaba */
function parse(body, user) {
  const pick = (key, old, fn) => (body?.[key] === undefined ? old : fn(body[key]));
  const v = {
    email: pick('email', user.email, (x) => String(x).trim().toLowerCase()),
    name: pick('name', user.name, (x) => String(x).trim().slice(0, 120)),
    active: pick('active', user.active, (x) => (x ? 1 : 0)),
    campus: pick('campus', user.sms_campus, (x) => String(x).trim().slice(0, 80)),
    daily: pick('daily', user.sms_daily, Number),
    password: String(body?.password || ''),
  };
  if (!EMAIL.test(v.email)) throw bad('Email no válido');
  if (db.prepare('SELECT 1 FROM users WHERE email = ? AND id != ?').get(v.email, user.id || 0)) throw bad('Ya hay un usuario con ese email');
  if (!Number.isInteger(v.daily) || v.daily < 0 || v.daily > 100000) throw bad('El tope de SMS al día no es válido');
  if ((v.password || !user.id) && (v.password.length < 8 || v.password.length > 200)) throw bad('La contraseña debe tener entre 8 y 200 caracteres');
  return v;
}

/** /api/users: solo administradores */
module.exports = function userRoutes() {
  const r = express.Router();
  r.use(auth.requireAdmin);

  r.get('/', (_req, res, next) => sms.catalog().then((c) => c.campuses, () => [])
    .then((campuses) => res.json({ campuses, users: db.prepare('SELECT * FROM users ORDER BY is_admin DESC, name COLLATE NOCASE, email').all().map(out) })).catch(next));

  r.post('/', (req, res) => {
    const v = parse(req.body, { email: '', name: '', active: 1, sms_campus: '', sms_daily: 5000 });
    const { lastInsertRowid } = db.prepare('INSERT INTO users (email, name, password_hash, active, sms_campus, sms_daily) VALUES (?, ?, ?, ?, ?, ?)')
      .run(v.email, v.name, auth.hashPassword(v.password), v.active, v.campus, v.daily);
    res.json(out(get(lastInsertRowid)));
  });

  r.put('/:id', (req, res) => {
    const user = get(req.params.id);
    if (!user) throw bad('Usuario no encontrado', 404);
    // Del administrador solo se cambian el nombre y el tope: lo demás está en Coolify
    const v = parse(user.is_admin ? { name: req.body?.name, daily: req.body?.daily } : req.body, user);
    const bump = v.password || (user.active && !v.active) || v.email !== user.email ? 1 : 0; // cierra sus sesiones
    db.prepare('UPDATE users SET email = ?, name = ?, active = ?, sms_campus = ?, sms_daily = ?, password_hash = ?, session_version = session_version + ? WHERE id = ?')
      .run(v.email, v.name, v.active, v.campus, v.daily, v.password ? auth.hashPassword(v.password) : user.password_hash, bump, user.id);
    res.json(out(get(user.id)));
  });

  r.delete('/:id', (req, res) => {
    const user = get(req.params.id);
    if (!user) throw bad('Usuario no encontrado', 404);
    if (user.is_admin) throw bad('No se puede borrar al administrador');
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id); // sus envíos se conservan, con su nombre
    res.json({ ok: true });
  });

  return r;
};
