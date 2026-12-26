// Avisos: bajas pendientes, programados que no salen y poco saldo. En la web siempre; por email si hay SMTP en Coolify.
const nodemailer = require('nodemailer');
const config = require('./config');
const { db } = require('./db');
const sms = require('./sms');

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const LOW_CREDITS = 100;
const get = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
const set = (key, value) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));

const ready = () => !!(config.smtp.host && config.smtp.user && config.smtp.pass);
const email = () => get('alert_email') || config.adminEmail;
const state = () => ({ ready: ready(), email: email() });

/** Lo que necesita atención ahora. `mark` cambia cuando hay algo nuevo: así no se repite el mismo email. */
function notices(credits, rate = 1) {
  const out = [];
  const off = db.prepare("SELECT COUNT(*) AS n, MAX(id) AS last FROM replies WHERE status = 'new'").get();
  if (off.n) out.push({ type: 'replies', mark: off.last, view: 'replies', text: off.n === 1 ? 'Hay 1 baja o respuesta sin gestionar.' : `Hay ${off.n} bajas o respuestas sin gestionar.` });
  const failed = db.prepare("SELECT id, list_name, response FROM sms_sends WHERE scheduled = 1 AND status = 'error' AND hidden = 0 AND created_at >= datetime('now', '-3 days') ORDER BY id DESC LIMIT 1").get();
  if (failed) out.push({ type: 'failed', mark: failed.id, view: 'log', text: `Un envío programado no ha salido${failed.list_name ? ` (${failed.list_name})` : ''}: ${failed.response}.` });
  const retry = db.prepare("SELECT id, error FROM sms_scheduled WHERE error != '' ORDER BY id DESC LIMIT 1").get();
  if (retry) out.push({ type: 'retry', mark: retry.id, view: 'log', text: `Un envío programado se está reintentando: ${retry.error}.` });
  if (credits !== null && credits !== undefined && credits < LOW_CREDITS) out.push({ type: 'credits', mark: 'low', view: 'sms', text: `Queda poco saldo en LabsMobile: ${credits} créditos.` });
  if (credits !== null && credits !== undefined) out.push(...shortages(credits, rate));
  return out;
}

const num = (n) => n.toLocaleString('es-ES', { useGrouping: 'always', maximumFractionDigits: 2 });
const WHEN = new Intl.DateTimeFormat('es-ES', { timeZone: config.tz, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
/** Programados reales para los que no va a llegar el saldo, contando antes los que salen primero */
function shortages(credits, rate) {
  let need = 0;
  const out = [];
  for (const s of db.prepare("SELECT id, list_name, phone, send_at, COALESCE(sms, people * parts) AS sms FROM sms_scheduled WHERE real = 1 AND status = 'pending' ORDER BY send_at, id").all()) {
    need += s.sms * rate;
    const missing = Math.ceil(need - credits);
    if (missing <= 0) continue;
    // Se avisa al programarlo y otra vez el día antes
    out.push({ type: `short-${s.id}`, mark: s.send_at - Date.now() < 24 * 60 * 60000 ? 'day' : 'soon', view: 'log', text: `${missing === 1 ? 'Falta 1 crédito' : `Faltan ${num(missing)} créditos`} para el envío del ${WHEN.format(s.send_at)} (${s.phone ? 'prueba' : s.list_name}). Recarga en LabsMobile antes de esa hora.` });
  }
  return out;
}

let transport;
async function mail(to, subject, text) {
  transport ||= nodemailer.createTransport({ name: new URL(config.publicUrl).hostname, host: config.smtp.host, port: config.smtp.port, secure: config.smtp.port === 465, requireTLS: config.smtp.port !== 465 && !config.smtp.plain, // plain: solo en las pruebas
    auth: { user: config.smtp.user, pass: config.smtp.pass }, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 20000 });
  await transport.sendMail({ from: { name: 'Web de SMS de Hillsong', address: config.smtp.from || config.smtp.user }, to, subject, text, headers: { 'Auto-Submitted': 'auto-generated' } });
}

/** Envía por email solo lo nuevo desde la última vez */
async function check() {
  if (!ready() || !email()) return;
  const credits = await sms.balance();
  const now = notices(credits, await sms.rate());
  // Los que ya no faltan se olvidan: si vuelve a faltar saldo, se vuelve a avisar
  if (credits !== null) for (const { key } of db.prepare("SELECT key FROM settings WHERE key LIKE 'alerted_short-%'").all()) if (!now.some((n) => `alerted_${n.type}` === key)) db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  for (const type of ['replies', 'failed', 'retry', 'credits']) {
    if (type === 'credits' && credits === null) continue; // no se sabe
    if (!now.some((n) => n.type === type) && type !== 'failed' && type !== 'replies') db.prepare('DELETE FROM settings WHERE key = ?').run(`alerted_${type}`);
  }
  const fresh = now.filter((n) => (typeof n.mark === 'number' ? n.mark > Number(get(`alerted_${n.type}`) || 0) : get(`alerted_${n.type}`) !== n.mark));
  if (!fresh.length) return;
  await mail(email(), fresh.length === 1 ? fresh[0].text.replace(/ \([^)]*\)/, '').replace(/[.:](\s.*)?$/s, '') : `${fresh.length} avisos de la web de SMS`, `Hola:\n\nLa web de SMS tiene algo pendiente de revisar.\n\n${fresh.map((n) => `- ${n.text}`).join('\n')}\n\nPuedes verlo en ${config.publicUrl}\n\nRecibes este correo porque tu dirección está puesta para los avisos de esa web.\n`);
  for (const n of fresh) set(`alerted_${n.type}`, n.mark);
}

async function setEmail(value) {
  const to = String(value || '').trim().toLowerCase();
  if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(to) || to.length > 200) throw bad('Escribe un email válido');
  set('alert_email', to);
  if (!ready()) return { ...state(), sent: false };
  try {
    await mail(to, 'Prueba de los avisos de la web de SMS', `Hola:\n\nEste correo es una prueba. Los avisos de ${config.publicUrl} (bajas pendientes, envíos programados que no salen y poco saldo) llegarán a esta dirección.\n\nSi lo has encontrado en «No deseado», márcalo como «No es spam».\n`);
  } catch (err) {
    console.warn('Email:', err.message);
    throw bad('Guardado, pero no se pudo enviar el email de prueba. Revisa los datos SMTP en Coolify.', 502);
  }
  return { ...state(), sent: true };
}

let running = false;
function start() {
  setInterval(() => {
    if (running) return;
    running = true;
    check().catch((err) => console.warn('Avisos:', err.message)).finally(() => { running = false; });
  }, 5 * 60000).unref();
}

module.exports = { notices, state, setEmail, check, start };
