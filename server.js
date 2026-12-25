const express = require('express');
const path = require('path');
const config = require('./src/config');
const auth = require('./src/auth');
const { db } = require('./src/db');
const replies = require('./src/replies');
const acks = require('./src/acks');
const backup = require('./src/backup');

const app = express();
if (config.production) app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use('/api/inbound', express.json({ limit: '20kb', type: () => true })); // venga con el tipo que venga
app.use('/api/sms/calc', express.json({ limit: '1mb' })); // puede llevar los móviles de un CSV
app.use(express.json({ limit: '20kb' }));
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; frame-ancestors 'none'; form-action 'self'; base-uri 'none'");
  if (config.production) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  next();
});
// Respuestas a los SMS: las manda LabsMobile, sin sesión, a una dirección con una clave
app.post('/api/inbound/:token', (req, res) => {
  if (!replies.validToken(req.params.token)) return res.status(404).json({ error: 'No encontrado' });
  replies.receive(req.body);
  res.json({ ok: true });
});
// Entregas: LabsMobile llama aquí una vez por móvil, con una firma propia de cada envío
app.get('/api/ack/:id/:key', (req, res) => {
  if (!acks.valid(req.params.id, req.params.key)) return res.status(404).json({ error: 'No encontrado' });
  acks.receive(req.params.id, req.query);
  res.json({ ok: true });
});
// Baja pública: sin sesión, así que no necesita el control de origen (hay navegadores que no lo mandan bien).
// Funciona también sin JavaScript: entonces responde con una página. El límite es alto porque muchos móviles comparten IP.
const offLimit = auth.limiter(100, 60 * 60 * 1000);
app.post('/api/baja', express.urlencoded({ extended: false, limit: '20kb' }), (req, res) => {
  const page = req.is('application/x-www-form-urlencoded');
  let status = 200;
  let error = '';
  try {
    if (offLimit.blocked(req.ip)) throw Object.assign(new Error('Demasiadas peticiones. Prueba más tarde.'), { status: 429 });
    offLimit.hit(req.ip);
    replies.requestOff(req.body);
  } catch (err) {
    status = err.status || 500;
    error = err.status ? err.message : 'Error interno';
    console.warn(`Baja rechazada (${status}): ${err.message}`); // sin el número
  }
  res.status(status).setHeader('Cache-Control', 'no-store');
  if (!page) return res.json(error ? { error } : { ok: true });
  res.type('html').send(`<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Dejar de recibir SMS</title><link rel="stylesheet" href="/styles.css"><main class="login"><div class="card"><h1>Dejar de recibir SMS</h1><p>${error ? `${error}. <a href="/b">Volver</a>` : 'Hecho: hemos recibido tu petición. No te enviaremos más SMS a este móvil.'}</p></div></main></html>`);
});
// Las peticiones que cambian datos deben venir de la propia web
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers.origin) {
    let host = null;
    try { host = new URL(req.headers.origin).host; } catch { /* origen no válido */ }
    if (host !== req.headers.host) return res.status(403).json({ error: 'Origen no permitido' });
  }
  next();
});
app.use(auth.loadUser);

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

app.get('/healthz', (_req, res) => res.json({ ok: true }));

// ---------- Sesión ----------

const isSuper = (u) => !!u.is_admin && u.email === config.adminEmail;
const meOut = (u) => ({ email: u.email, name: u.name, is_admin: !!u.is_admin, super: isSuper(u), pending: u.is_admin ? replies.pending() : 0 });

const loginLimit = auth.limiter(8, 15 * 60 * 1000);
app.post('/api/login', (req, res) => {
  if (loginLimit.blocked(req.ip)) throw bad('Demasiados intentos. Prueba en unos minutos.', 429);
  const email = String(req.body?.email || '').trim().toLowerCase();
  const user = email ? db.prepare('SELECT * FROM users WHERE email = ?').get(email) : null;
  if (!auth.checkLogin(user, String(req.body?.password || ''))) {
    loginLimit.hit(req.ip);
    throw bad('Email o contraseña incorrectos', 401);
  }
  loginLimit.clear(req.ip);
  db.prepare('UPDATE users SET last_login_at = CURRENT_TIMESTAMP WHERE id = ?').run(user.id);
  auth.setSessionCookie(res, user);
  res.json(meOut(user));
});
app.post('/api/logout', (_req, res) => (auth.clearSessionCookie(res), res.json({ ok: true })));
app.get('/api/me', auth.requireAuth, (req, res) => res.json(meOut(req.user)));

const pwLimit = auth.limiter(8, 15 * 60 * 1000);
app.post('/api/me/password', auth.requireAuth, (req, res) => {
  if (pwLimit.blocked(req.ip)) throw bad('Demasiados intentos. Prueba en unos minutos.', 429);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (isSuper(user)) throw bad('Tu contraseña se cambia en Coolify (ADMIN_PASSWORD)');
  if (!auth.checkLogin(user, String(req.body?.current || ''))) {
    pwLimit.hit(req.ip);
    throw bad('La contraseña actual no es correcta');
  }
  const next = String(req.body?.next || '');
  if (next.length < 8 || next.length > 200) throw bad('La nueva contraseña debe tener entre 8 y 200 caracteres');
  db.prepare('UPDATE users SET password_hash = ?, session_version = session_version + 1 WHERE id = ?').run(auth.hashPassword(next), user.id);
  pwLimit.clear(req.ip);
  auth.setSessionCookie(res, db.prepare('SELECT * FROM users WHERE id = ?').get(user.id)); // sigue dentro en este navegador
  res.json({ ok: true });
});

// Copia de seguridad: solo el administrador principal
app.get('/api/backup', auth.requireAuth, (req, res, next) => {
  if (!isSuper(req.user)) throw bad('Solo para el administrador principal', 403);
  const copy = backup.forDownload();
  res.download(copy.file, copy.name, { headers: { 'Cache-Control': 'no-store' } }, (err) => {
    copy.done();
    if (err && !res.headersSent) next(err);
  });
});

// Página pública de baja (enlace corto que puede ir en los SMS)
app.get('/b', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'b.html')));

app.use('/api/users', require('./src/user-routes')());
app.use('/api/replies', require('./src/reply-routes')());
app.use('/api/sms', require('./src/sms-routes')());

app.use(express.static(path.join(__dirname, 'public')));
app.use('/api', (_req, res) => res.status(404).json({ error: 'No encontrado' }));
app.use((err, _req, res, _next) => {
  if (err.name === 'PcoError') {
    console.error(err.message);
    return res.status(502).json({ error: err.message });
  }
  if (!err.status || err.status >= 500) console.error(err.status ? err.message : err);
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Error interno', ...(err.ask ? { ask: err.ask } : {}) });
});

// Administrador principal (ADMIN_EMAIL)
if (config.adminEmail) {
  db.prepare("INSERT INTO users (email, name, is_admin) VALUES (?, 'Administrador', 1) ON CONFLICT(email) DO UPDATE SET is_admin = 1, active = 1").run(config.adminEmail);
}
for (const [value, name] of [[config.adminEmail, 'ADMIN_EMAIL'], [config.adminPassword, 'ADMIN_PASSWORD'], [config.pco.appId && config.pco.secret, 'PCO_APP_ID / PCO_SECRET'], [config.labs.user && config.labs.token, 'LABS_USER / LABS_TOKEN']]) {
  if (!value) console.warn(`Falta ${name}`);
}

if (require.main === module) {
  require('./src/sms').startScheduler();
  require('./src/alerts').start();
  backup.start();
  acks.purge();
  setInterval(acks.purge, 24 * 60 * 60 * 1000).unref();
}
if (require.main === module) app.listen(config.port, () => console.log(`SMS en http://localhost:${config.port}`));
module.exports = { app };
