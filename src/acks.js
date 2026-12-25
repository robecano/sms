// Entregas: LabsMobile avisa por cada móvil. De los entregados solo se guarda una huella; de los fallidos, el número 30 días.
const crypto = require('crypto');
const config = require('./config');
const { db } = require('./db');

const hmac = (s) => crypto.createHmac('sha256', config.sessionSecret).update(s).digest('hex');
const sign = (id) => hmac(`ack|${id}`).slice(0, 32);
const url = (id) => `${config.publicUrl}/api/ack/${id}/${sign(id)}`;
const valid = (id, key) => /^\d+$/.test(id) && String(key).length === 32 && crypto.timingSafeEqual(Buffer.from(sign(id)), Buffer.from(String(key).padEnd(32).slice(0, 32)));

function receive(id, q) {
  const phone = String(q.msisdn || '').replace(/\D/g, '').slice(0, 20);
  const level = String(q.acklevel || '').toLowerCase();
  const status = String(q.status || '').toLowerCase();
  const desc = String(q.desc || '').toUpperCase().replace(/[^A-Z0-9_ -]/g, '').slice(0, 40);
  if (!phone) return;
  // «operator» o «gateway» correctos solo dicen que va de camino
  const state = level === 'error' || status === 'ko' ? 'ko' : level === 'handset' && status === 'ok' ? 'ok' : null;
  if (!state || !db.prepare('SELECT 1 FROM sms_sends WHERE id = ? AND hidden = 0').get(Number(id))) return;
  db.prepare(`INSERT INTO sms_acks (send_id, key, state, detail, phone) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(send_id, key) DO UPDATE SET state = excluded.state, detail = excluded.detail, phone = excluded.phone WHERE sms_acks.state != 'ok'`)
    .run(Number(id), hmac(`${id}|${phone}`).slice(0, 24), state, desc, state === 'ko' ? phone : '');
}

const failed = (id) => db.prepare("SELECT phone, detail FROM sms_acks WHERE send_id = ? AND state = 'ko' AND phone != '' ORDER BY phone LIMIT 1000").all(Number(id));
const purge = () => db.exec("UPDATE sms_acks SET phone = '' WHERE phone != '' AND created_at < datetime('now', '-30 days')");

module.exports = { url, valid, receive, failed, purge };
