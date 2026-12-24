const crypto = require('crypto');
const config = require('./config');
const { db } = require('./db');
const { request, attrs, relId } = require('./pco');
const { spanishMobile } = require('./sms');

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

// ---------- Entrada: LabsMobile llama a una dirección secreta con cada SMS recibido ----------

function inboundToken() {
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('inbound_token', ?)").run(crypto.randomBytes(24).toString('hex'));
  return db.prepare("SELECT value FROM settings WHERE key = 'inbound_token'").get().value;
}
const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();
const validToken = (t) => crypto.timingSafeEqual(digest(t), digest(inboundToken()));

function receive(body) {
  const phone = String(body?.msisdn || '').replace(/\D/g, '').slice(0, 20);
  const message = String(body?.message ?? '').trim().slice(0, 1000);
  if (!phone) throw bad('Falta el número');
  // Si LabsMobile repite el aviso (mismo número, hora y texto) no se duplica
  const key = digest(`${phone}|${body.timestamp || ''}|${message}`).toString('hex');
  db.prepare('INSERT OR IGNORE INTO replies (phone, message, dedupe) VALUES (?, ?, ?)').run(phone, message, key);
}

/** Baja pedida en la página pública. Una por móvil: si repite, se actualiza. No dice si el móvil existe. */
const MAX_WEB = 1000;
function requestOff(body) {
  const phone = spanishMobile(body?.phone);
  if (!phone) throw bad('Escribe un móvil español, por ejemplo 600 000 000');
  const message = String(body?.comment ?? '').trim().slice(0, 300);
  if (db.prepare("UPDATE replies SET message = CASE WHEN ? = '' THEN message ELSE ? END WHERE phone = ? AND source = 'web' AND status = 'new'").run(message, message, phone).changes) return;
  if (db.prepare("SELECT COUNT(*) AS n FROM replies WHERE source = 'web' AND status = 'new'").get().n >= MAX_WEB) throw bad('Ahora no se puede. Prueba más tarde.', 503);
  db.prepare("INSERT INTO replies (phone, message, dedupe, source) VALUES (?, ?, ?, 'web')").run(phone, message, crypto.randomUUID());
}

const pending = () => db.prepare("SELECT COUNT(*) AS n FROM replies WHERE status = 'new'").get().n;
const list = () => ({
  pending: db.prepare("SELECT id, phone, message, source, created_at FROM replies WHERE status = 'new' ORDER BY id DESC LIMIT 200").all(),
  done: db.prepare("SELECT id, phone, message, source, created_at, status, people, handled_by, handled_at FROM replies WHERE status != 'new' ORDER BY handled_at DESC, id DESC LIMIT 100").all(),
  inboundPath: `/api/inbound/${inboundToken()}`,
});
function read(id) {
  const r = db.prepare("SELECT * FROM replies WHERE id = ? AND status = 'new'").get(Number(id));
  if (!r) throw bad('Esta respuesta ya se ha gestionado', 404);
  return r;
}

// ---------- De quién es ese número en Planning Center ----------

/** Perfiles con ese móvil. Se comprueba aquí número a número: no basta con lo que devuelva la búsqueda. */
async function findPeople(phone) {
  const mobile = spanishMobile(phone);
  if (!mobile) return [];
  for (const [field, value] of [['search_phone_number_e164', `+${mobile}`], ['search_phone_number', mobile.slice(2)]]) {
    const json = await request('GET', '/people/v2/people', { query: { [`where[${field}]`]: value, include: 'phone_numbers,field_data,primary_campus', per_page: 100 } });
    const byKey = new Map((json.included || []).map((i) => [`${i.type}:${i.id}`, i]));
    const related = (p, rel, type) => (p.relationships?.[rel]?.data || []).map((r) => byKey.get(`${type}:${r.id}`)).filter(Boolean);
    const found = (json.data || []).filter((p) => related(p, 'phone_numbers', 'PhoneNumber').some((t) => spanishMobile(attrs(t).number) === mobile || spanishMobile(attrs(t).e164) === mobile));
    if (found.length) {
      return found.map((p) => {
        const a = attrs(p);
        const consent = related(p, 'field_data', 'FieldDatum').filter((f) => relId(f, 'field_definition') === config.smsConsentField);
        return {
          id: String(p.id), name: String(a.name || '').trim() || '(sin nombre)', active: a.status !== 'inactive',
          campus: attrs(byKey.get(`Campus:${relId(p, 'primary_campus')}`)).name || '',
          sms: consent.some((f) => String(attrs(f).value).toLowerCase() === 'true'),
          staff: !!a.site_administrator || !!(a.people_permissions && a.people_permissions !== 'no access'),
          url: p.links?.html || `https://people.planningcenteronline.com/people/${p.id}`,
          consentIds: consent.map((f) => String(f.id)),
        };
      });
    }
  }
  return [];
}
const personOut = ({ consentIds, ...p }) => p;
const peopleOf = async (id) => (await findPeople(read(id).phone)).map(personOut);

// ---------- Acciones ----------

/** «SMS Marketing» en No en todos los perfiles con ese móvil: si quedara uno en Sí, seguiría recibiendo SMS */
async function revoke(people) {
  for (const p of people.filter((x) => x.sms)) {
    for (const id of p.consentIds) {
      await request('PATCH', `/people/v2/field_data/${id}`, { body: { data: { type: 'FieldDatum', id, attributes: { value: 'false' } } } });
    }
  }
}
function finish(id, status, people, user) {
  db.prepare("UPDATE replies SET status = ?, people = ?, handled_by = ?, handled_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'new'")
    .run(status, people.map((p) => p.name).join(', '), user.name || user.email, Number(id));
}
async function mustFind(id) {
  const people = await findPeople(read(id).phone);
  if (!people.length) throw bad('No encuentro ese móvil en Planning Center. Búscalo allí a mano.', 404);
  return people;
}

async function smsOff(id, user) {
  const people = await mustFind(id);
  await revoke(people);
  finish(id, 'sms_off', people, user);
  return { people: people.map((p) => p.name) };
}

async function inactivate(id, personId, user) {
  const people = await mustFind(id);
  const person = people.find((p) => p.id === String(personId));
  if (!person) throw bad('Elige la persona');
  if (person.staff) throw bad(`${person.name} tiene permisos en Planning Center. Hazlo allí a mano, para no quitarle el acceso por error.`);
  await revoke(people);
  await request('PATCH', `/people/v2/people/${person.id}`, { body: { data: { type: 'Person', id: person.id, attributes: { status: 'inactive' } } } });
  finish(id, 'inactive', [person], user);
  return { people: [person.name] };
}

function ignore(id) {
  read(id);
  db.prepare("DELETE FROM replies WHERE id = ? AND status = 'new'").run(Number(id));
}

module.exports = { inboundToken, validToken, receive, requestOff, pending, list, peopleOf, smsOff, inactivate, ignore };
