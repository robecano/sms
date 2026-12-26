const crypto = require('crypto');
const config = require('./config');
const { db } = require('./db');
const { request, getAll, attrs, relId } = require('./pco');
const { clean, measure, hasName, withName, cleanName, NAME } = require('../public/text');
const acks = require('./acks');

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

const NO_CAMPUS = 'Sin campus';
const MAX_PEOPLE = 10000;      // límite de LabsMobile por petición
const MAX_PARTS = 3;
const TESTS_PER_DAY = 10;
const CALC_MINUTES = 15;
const RETRY_MS = 10 * 60000;   // un programado que falla antes de enviar se reintenta a los 10 minutos…
const LATE_MS = 60 * 60000;    // …y pasada una hora de su hora ya no sale
const MAX_AHEAD_MS = 366 * 86400000;

// ---------- Modo: SIMULADO hasta que un administrador lo cambie ----------

const isReal = () => db.prepare("SELECT value FROM settings WHERE key = 'sms_mode'").get()?.value === 'real';
function setReal(real) {
  db.prepare("INSERT INTO settings (key, value) VALUES ('sms_mode', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(real ? 'real' : 'simulated');
}

// ---------- LabsMobile ----------

const configured = () => !!(config.labs.user && config.labs.token);
async function labs(path, body) {
  if (!configured()) throw bad('Faltan LABS_USER / LABS_TOKEN en la configuración', 503);
  const res = await fetch(config.labs.base + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Basic ' + Buffer.from(`${config.labs.user}:${config.labs.token}`).toString('base64'), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60000),
  });
  return { status: res.status, body: await res.json() };
}
/** Créditos que quedan, o null si no se puede saber */
async function balance() {
  try {
    const { status, body } = await labs('/json/balance');
    return status === 200 && body.credits !== undefined ? Number(body.credits) : null;
  } catch {
    return null;
  }
}

// ---------- Coste aproximado: SMS × créditos por SMS a España × precio del crédito ----------

const DEFAULT_PRICE = 0.045; // € sin IVA; cambia según el pack que se compre
const price = () => Number(db.prepare("SELECT value FROM settings WHERE key = 'credit_eur'").get()?.value) || DEFAULT_PRICE;
function setPrice(value) {
  const n = Number(value);
  if (!(n > 0 && n <= 1)) throw bad('Escribe un precio entre 0,001 y 1 €');
  db.prepare("INSERT INTO settings (key, value) VALUES ('credit_eur', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(n));
}
let rateCache = null;
/** Créditos por SMS a España según LabsMobile (un día en memoria). Si no se puede saber, 1. */
async function rate() {
  if (rateCache && Date.now() - rateCache.at < 86400000) return rateCache.value;
  try {
    const { status, body } = await labs('/json/prices', { countries: ['ES'], format: 'JSON' });
    const flat = [body, ...Object.values(body || {})].flatMap((x) => (Array.isArray(x) ? x : [x, ...(x && typeof x === 'object' ? Object.values(x) : [])]));
    const value = Number((body?.ES || flat.find((x) => x?.isocode === 'ES'))?.credits);
    if (status === 200 && value > 0) {
      rateCache = { at: Date.now(), value };
      return value;
    }
  } catch { /* se usa 1 */ }
  return 1;
}
const round = (n) => Math.round(n * 100) / 100;
/** { credits, eur } de un número de SMS */
async function costOf(sms) {
  const credits = round(sms * await rate());
  return { credits, eur: round(credits * price()) };
}

// ---------- Listas y ciudades de Planning Center ----------

let catalogCache = null;
/** Listas y campus, guardados 5 minutos. Las personas nunca se guardan: se leen en cada cálculo. */
async function catalog() {
  if (catalogCache && Date.now() - catalogCache.at < 5 * 60000) return catalogCache.value;
  const [lists, campuses] = await Promise.all([getAll('/people/v2/lists', { order: 'name' }), getAll('/people/v2/campuses')]);
  const value = {
    lists: lists.data.map((l) => ({ id: String(l.id), name: String(attrs(l).name || '').trim(), total: attrs(l).total_people ?? null })),
    campuses: campuses.data.map((c) => String(attrs(c).name || '').trim()).filter(Boolean),
  };
  catalogCache = { at: Date.now(), value };
  return value;
}

// ---------- A quién le llega ----------

/** 34XXXXXXXXX si es un móvil español; si no, null */
function spanishMobile(value) {
  let n = String(value || '').replace(/\D/g, '').replace(/^00/, '');
  if (/^\d{9}$/.test(n)) n = '34' + n;
  return /^34(6\d|7[1-9])\d{7}$/.test(n) ? n : null;
}

/** Personas de la lista (leídas ahora mismo de PCO) que son del campus, han dado permiso y tienen móvil español */
function pickRecipients({ data, included }, campus, consentField) {
  const byKey = new Map(included.map((i) => [`${i.type}:${i.id}`, i]));
  const related = (p, rel, type) => (p.relationships?.[rel]?.data || []).map((r) => byKey.get(`${type}:${r.id}`)).filter(Boolean);
  const out = { total: data.length, otherCampus: 0, noConsent: 0, children: 0, inactive: 0, noMobile: 0, repeated: 0 };
  const phones = new Set();
  const names = new Map();
  for (const p of data) {
    const campusId = relId(p, 'primary_campus');
    const name = campusId ? String(attrs(byKey.get(`Campus:${campusId}`)).name || '').trim() : NO_CAMPUS;
    if (campus && name !== campus) { out.otherCampus++; continue; }
    const answers = related(p, 'field_data', 'FieldDatum').filter((f) => relId(f, 'field_definition') === consentField);
    if (!answers.length || !answers.every((f) => String(attrs(f).value).trim().toLowerCase() === 'true')) { out.noConsent++; continue; }
    if (attrs(p).child) { out.children++; continue; }
    if (attrs(p).status && attrs(p).status !== 'active') { out.inactive++; continue; }
    const weight = (t) => (/m[oó]vil|mobile/i.test(attrs(t).location || '') ? 2 : 0) + (attrs(t).primary ? 1 : 0);
    const mobile = related(p, 'phone_numbers', 'PhoneNumber').sort((a, b) => weight(b) - weight(a))
      .map((t) => spanishMobile(attrs(t).number) || spanishMobile(attrs(t).e164)).find(Boolean);
    if (!mobile) { out.noMobile++; continue; }
    const first = cleanName(attrs(p).first_name);
    if (phones.has(mobile)) {
      if (names.get(mobile) !== first) names.set(mobile, ''); // móvil compartido: sin nombre
      out.repeated++;
      continue;
    }
    phones.add(mobile);
    names.set(mobile, first);
  }
  return { phones: [...phones], names, stats: out };
}

// ---------- Nombres: cuántos SMS son de verdad ----------

/** Con {nombre} cada mensaje mide distinto: { sms, longer, unnamed, long } */
function sizeUp(text, m, phones, names) {
  if (!hasName(text)) return { sms: phones.length * m.parts, longer: 0, unnamed: 0, long: m.parts > 1 };
  let total = 0;
  let longer = 0;
  let unnamed = 0;
  let max = 1;
  for (const p of phones) {
    const name = names?.get(p) || '';
    if (!name) unnamed++;
    const { parts } = measure(withName(text, name));
    if (parts > MAX_PARTS) throw bad(`Con algunos nombres el mensaje pasa de ${MAX_PARTS} SMS. Acórtalo un poco.`);
    if (parts > m.parts) longer++;
    max = Math.max(max, parts);
    total += parts;
  }
  return { sms: total, longer, unnamed, long: max > 1 };
}

// ---------- Horario ----------

const LOCAL_HOUR = new Intl.DateTimeFormat('en-GB', { timeZone: config.tz, hour: '2-digit', hourCycle: 'h23' });
const isNight = (ms) => { const hour = Number(LOCAL_HOUR.format(ms)); return hour >= config.quiet[0] || hour < config.quiet[1]; };
function checkNight(c, when, ok) {
  if (c.real && isNight(when) && ok !== true) throw Object.assign(bad('Es de noche: entre las 22:00 y las 8:00 hay que confirmarlo dos veces', 409), { ask: 'night' });
}

// ---------- Permisos y topes de cada uno ----------

const LOCAL_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: config.tz });
/** SMS y pruebas de hoy (hora local). Cuenta también lo que está en marcha o quedó sin respuesta. */
function usage(userId) {
  const today = LOCAL_DAY.format(new Date());
  const rows = db.prepare("SELECT kind, COALESCE(sms, people * parts) AS sms, created_at FROM sms_sends WHERE user_id = ? AND kind != 'simulated' AND status != 'error' AND created_at >= datetime('now', '-2 days')").all(userId)
    .filter((r) => LOCAL_DAY.format(new Date(r.created_at.replace(' ', 'T') + 'Z')) === today);
  return { sms: rows.reduce((n, r) => n + r.sms, 0), tests: rows.filter((r) => r.kind === 'test').length };
}

function readMessage(body) {
  const text = clean(String(body?.text || '').slice(0, 2000), body?.stripAccents !== false);
  if (!text) throw bad('Escribe el mensaje');
  const gap = text.match(/\[[^\]\n]{1,40}\]/);
  if (gap) throw bad(`Falta rellenar ${gap[0]} en el mensaje`);
  const odd = text.replace(NAME, '').match(/\{[^}\n]*\}/);
  if (odd) throw bad(`No conozco ${odd[0]}. Solo se puede usar {nombre}.`);
  const m = measure(withName(text, 'Ana')); // los nombres cortos dan el mínimo; el total exacto se cuenta persona a persona
  if (m.parts > MAX_PARTS) throw bad(`El mensaje es demasiado largo: máximo ${MAX_PARTS} SMS por persona`);
  return { text, m };
}

/** Lo que se ve al abrir la sección */
async function overview(user) {
  const [{ lists, campuses }, credits, perSms] = await Promise.all([catalog(), balance(), rate()]);
  return {
    configured: configured(), real: isReal(), credits,
    rate: perSms, price: price(), daily: user.sms_daily, used: usage(user.id).sms,
    lists,
    campuses: user.sms_campus ? [user.sms_campus] : [...campuses, NO_CAMPUS],
    allCampuses: !user.sms_campus,
  };
}

// ---------- Calcular (en segundo plano: una lista grande tarda un par de minutos) ----------

const calcs = new Map();
setInterval(() => {
  for (const [id, c] of calcs) if (c.at + CALC_MINUTES * 60000 < Date.now()) calcs.delete(id);
}, 60000).unref();

/** Lee la lista ahora mismo y devuelve a quién le llega */
async function readRecipients(listId, campus) {
  const res = await getAll(`/people/v2/lists/${listId}/people`, { include: 'phone_numbers,field_data,primary_campus' });
  const { phones: allowed, names, stats } = pickRecipients(res, campus, config.smsConsentField);
  // Quien ha pedido la baja en la web no recibe nada mientras se revisa
  const asked = new Set(db.prepare("SELECT phone FROM replies WHERE source = 'web' AND status = 'new'").all().map((r) => r.phone));
  const phones = allowed.filter((p) => !asked.has(p));
  stats.asked = allowed.length - phones.length;
  if (!phones.length) throw bad('Nadie de esta selección tiene permiso y móvil español');
  if (phones.length > MAX_PEOPLE) throw bad(`Son más de ${MAX_PEOPLE} personas. Elige una ciudad o una lista más pequeña.`);
  return { phones, names, stats };
}
// ---------- CSV: una columna con un móvil por fila ----------

/** Móviles que no deben recibir nada: «SMS Marketing» en No en Planning Center, y bajas pedidas o hechas en la web */
async function blockedPhones() {
  const { data } = await getAll('/people/v2/field_data', { 'where[field_definition_id]': config.smsConsentField, 'where[value]': 'false' });
  const ids = [...new Set(data.filter((f) => relId(f, 'field_definition') === config.smsConsentField && String(attrs(f).value).trim().toLowerCase() !== 'true').map((f) => relId(f, 'customizable')).filter(Boolean))];
  const blocked = new Set();
  for (let i = 0; i < ids.length; i += 5) {
    const found = await Promise.all(ids.slice(i, i + 5).map((id) => request('GET', `/people/v2/people/${id}/phone_numbers`, { query: { per_page: 100 } }).catch((err) => {
      if (err.status === 404) return { data: [] }; // el perfil ya no existe
      throw err;
    })));
    for (const t of found.flatMap((r) => r.data || [])) for (const n of [attrs(t).number, attrs(t).e164]) if (spanishMobile(n)) blocked.add(spanishMobile(n));
  }
  for (const r of db.prepare("SELECT phone FROM replies WHERE (source = 'web' AND status = 'new') OR status = 'inactive'").all()) blocked.add(r.phone);
  return blocked;
}

/** Celdas del CSV → móviles sin repetir y sin bajas. La primera fila puede ser un título. */
async function readCsv(cells) {
  const cell60 = (c) => String(c ?? '').trim().slice(0, 60);
  const rows = cells.map((c) => (Array.isArray(c) ? [cell60(c[0]), cell60(c[1])] : [cell60(c), ''])).filter(([c]) => c);
  if (rows.length && !/\d/.test(rows[0][0])) rows.shift();
  const names = new Map();
  const stats = { csv: true, total: rows.length, invalid: 0, repeated: 0, off: 0, examples: [] };
  const all = new Set();
  for (const [cell, name] of rows) {
    const phone = /[a-z]/i.test(cell) ? null : spanishMobile(cell.replace(/[.,]0+$/, ''));
    if (!phone) { stats.invalid++; if (stats.examples.length < 5) stats.examples.push(cell); } else if (all.has(phone)) stats.repeated++;
    else { all.add(phone); names.set(phone, cleanName(name)); }
  }
  if (!all.size) throw bad('No hay ningún móvil español en el archivo. Tiene que haber un número por fila, en la primera columna.');
  if (all.size > MAX_PEOPLE) throw bad(`El archivo tiene más de ${MAX_PEOPLE} móviles. Divídelo en varios.`);
  const blocked = await blockedPhones();
  const phones = [...all].filter((p) => !blocked.has(p));
  stats.off = all.size - phones.length;
  if (!phones.length) throw bad('Todos los móviles del archivo están de baja');
  return { phones, names, stats };
}

const pcoError = (err) => (err.status && err.message ? err.message : 'No se pudo leer Planning Center. Prueba otra vez.');

async function startCalc(user, body) {
  const { text, m } = readMessage(body);
  const csv = body?.list === 'csv';
  let list;
  let campus = '';
  if (csv) {
    // En un CSV no se sabe la ciudad: solo para quien puede enviar a todas
    if (user.sms_campus) throw bad('Solo puede enviar a un CSV quien tiene todas las ciudades', 403);
    if (!Array.isArray(body.phones) || !body.phones.length) throw bad('Elige un archivo CSV');
    if (body.consent !== true) throw bad('Marca que estas personas han dado permiso');
    list = { id: 'csv', name: `CSV: ${String(body.fileName || 'archivo').replace(/[\r\n]/g, ' ').slice(0, 80)}` };
  } else {
    list = (await catalog()).lists.find((l) => l.id === String(body?.list || ''));
    if (!list) throw bad('Elige una lista');
    if (!user.sms_campus && typeof body?.campus !== 'string') throw bad('Elige una ciudad');
    campus = user.sms_campus || body.campus; // vacío = todas
  }
  if ([...calcs.values()].some((c) => c.userId === user.id && c.state === 'working')) throw bad('Ya hay un cálculo en marcha. Espera a que termine.', 409);
  const id = crypto.randomUUID();
  const calc = { userId: user.id, at: Date.now(), state: 'working', listId: list.id, list: list.name, campus, text, m, real: isReal() };
  calcs.set(id, calc);
  (csv ? readCsv(body.phones) : readRecipients(list.id, campus))
    .then((found) => {
      if (csv && hasName(text) && !found.phones.some((p) => found.names.get(p))) throw bad('El mensaje lleva {nombre}, pero el archivo no tiene nombres. Ponlos en la segunda columna.');
      Object.assign(calc, { size: sizeUp(text, m, found.phones, found.names), ...found, state: 'ready', at: Date.now() });
    })
    .catch((err) => Object.assign(calc, { state: 'error', at: Date.now(), error: pcoError(err) }));
  return { id };
}

function getCalc(user, id) {
  const c = calcs.get(String(id));
  if (!c || c.userId !== user.id) throw bad('Este cálculo ha caducado o ya se ha enviado. Calcula otra vez.', 404);
  return c;
}
async function calcStatus(user, id) {
  const c = getCalc(user, id);
  if (c.state === 'working') return { state: c.state };
  if (c.state === 'error') return { state: c.state, error: c.error };
  return {
    state: c.state, real: c.real, list: c.list, campus: c.campus, text: c.text, people: c.phones.length, parts: c.m.parts,
    sms: c.size.sms, longer: c.size.longer, unnamed: c.size.unnamed, stats: c.stats, credits: await balance(), cost: await costOf(c.size.sms),
  };
}

// ---------- Enviar ----------

async function checkSpend(user, sms) {
  const credits = await balance();
  if (credits === null) throw bad('No se puede comprobar el saldo de LabsMobile. Prueba más tarde.', 503);
  const need = (await costOf(sms)).credits;
  if (credits < need) throw bad(`Falta saldo en LabsMobile: hacen falta ${need} créditos y hay ${credits}`);
}
/** Sin `await` entre esto y guardar el envío: dos a la vez no pueden pasarse del tope */
function checkDaily(user, sms) {
  const used = usage(user.id);
  if (used.sms + sms > user.sms_daily) throw bad(`Superas tu tope diario: ${user.sms_daily} SMS, y hoy llevas ${used.sms}`);
  return used;
}

async function deliver(user, kind, { phones, names, text, m, size = sizeUp(text, m, phones, names), list = '', campus = '', scheduledId, check }) {
  const cost = kind === 'simulated' ? null : (await costOf(size.sms)).eur;
  // Sin `await` desde aquí hasta guardar: el tope se mira y el envío se anota de una vez
  check?.();
  let lastInsertRowid;
  db.exec('BEGIN IMMEDIATE');
  try {
    // Un programado sale una sola vez: solo envía quien consigue borrar su fila
    if (scheduledId && !db.prepare("DELETE FROM sms_scheduled WHERE id = ? AND status = 'working'").run(scheduledId).changes) throw bad('Este envío programado ya no existe');
    ({ lastInsertRowid } = db.prepare("INSERT INTO sms_sends (user_id, user_name, kind, list_name, campus, people, parts, text, cost, sms, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sending')")
      .run(user.id, user.name || user.email, kind, list, campus, phones.length, m.parts, text, cost, size.sms));
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  const finish = (status, ref, response) => db.prepare('UPDATE sms_sends SET status = ?, ref = ?, response = ? WHERE id = ?').run(status, String(ref || ''), String(response || '').slice(0, 300), lastInsertRowid);
  const personal = hasName(text);
  const body = { message: text.replace(NAME, '%name%'), recipient: phones.map((msisdn) => ({ msisdn })), label: 'planning-center' };
  if (config.smsSender) body.tpoa = config.smsSender;
  if (personal) body.parameters = phones.map((msisdn) => ({ name: { msisdn, value: withName('{nombre}', names?.get(msisdn)) } }));
  if (size.long) body.long = 1;
  if (m.unicode) body.ucs2 = 1;
  if (kind === 'simulated') body.test = 1;
  else body.ackurl = acks.url(lastInsertRowid);
  let out;
  try {
    out = await labs('/json/send', body);
  } catch (err) {
    finish('unknown', '', err.message);
    throw bad('No llegó la respuesta de LabsMobile. NO repitas el envío: puede que los SMS sí hayan salido. Míralo antes en el Histórico de LabsMobile.', 502);
  }
  if (String(out.body.code) !== '0') {
    finish('error', out.body.subid, out.body.message);
    throw bad(`LabsMobile dio un error: ${out.body.message || out.status}`, 502);
  }
  finish('accepted', out.body.subid, out.body.message);
  return { real: kind !== 'simulated', people: phones.length };
}

/** El cálculo listo para enviar o programar, con el número de personas confirmado si es real */
function confirmed(user, id, confirm) {
  const c = getCalc(user, id);
  if (c.state !== 'ready') throw bad('El cálculo aún no ha terminado');
  if (c.real !== isReal() || (user.sms_campus && user.sms_campus !== c.campus)) throw bad('Algo ha cambiado desde el cálculo. Calcula otra vez.');
  if (c.real && Number(confirm) !== c.phones.length) throw bad('Escribe el número de personas para confirmar');
  return c;
}

async function send(user, id, confirm, night) {
  const c = confirmed(user, id, confirm);
  checkNight(c, Date.now(), night);
  const check = c.real ? () => checkDaily(user, c.size.sms) : undefined;
  if (c.real) {
    await checkSpend(user, c.size.sms);
    getCalc(user, id); // por si se ha enviado mientras se miraba el saldo
    check();
  }
  calcs.delete(String(id)); // un cálculo solo sirve para un envío
  return deliver(user, c.real ? 'real' : 'simulated', { ...c, check });
}

async function sendTest(user, body) {
  const { text, m } = readMessage(body);
  const phone = spanishMobile(body?.phone);
  if (!phone) throw bad('Escribe un móvil español');
  const real = isReal();
  if (real) await checkSpend(user, m.parts);
  const check = real ? () => {
    if (checkDaily(user, m.parts).tests >= TESTS_PER_DAY) throw bad(`Ya has hecho ${TESTS_PER_DAY} pruebas hoy`);
  } : undefined;
  return deliver(user, real ? 'test' : 'simulated', { phones: [phone], names: new Map([[phone, cleanName(user.name)]]), text, m, check });
}

// ---------- Programar ----------

function futureTime(at) {
  const when = typeof at === 'string' ? Date.parse(at) : NaN;
  if (!(when > Date.now())) throw bad('Elige una fecha y hora futuras');
  if (when > Date.now() + MAX_AHEAD_MS) throw bad('Como mucho, a un año vista');
  return when;
}

/** Guarda el envío para más tarde. Los móviles no se guardan (salvo los de un CSV): se vuelve a leer la lista a la hora de enviar. */
function schedule(user, id, { confirm, at, night } = {}) {
  const c = confirmed(user, id, confirm);
  const when = futureTime(at);
  checkNight(c, when, night);
  const { sms } = c.size;
  if (c.real && sms > user.sms_daily) throw bad(`Superas tu tope diario: ${user.sms_daily} SMS`);
  db.prepare('INSERT INTO sms_scheduled (user_id, user_name, real, list_id, list_name, campus, text, people, parts, send_at, phones, sms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(user.id, user.name || user.email, c.real ? 1 : 0, c.listId, c.list, c.campus, c.text, c.phones.length, c.m.parts, when, c.listId === 'csv' ? JSON.stringify(c.phones.map((p) => [p, c.names.get(p) || ''])) : '', sms);
  calcs.delete(String(id));
  return { ok: true };
}

/** Prueba programada: el mismo camino que un envío programado, pero a un solo móvil */
function scheduleTest(user, body) {
  const { text, m } = readMessage(body);
  const phone = spanishMobile(body?.phone);
  if (!phone) throw bad('Escribe un móvil español');
  const when = futureTime(body?.at);
  if (db.prepare("SELECT COUNT(*) AS n FROM sms_scheduled WHERE user_id = ? AND phone != '' AND status != 'failed'").get(user.id).n >= TESTS_PER_DAY) throw bad(`Ya tienes ${TESTS_PER_DAY} pruebas programadas`);
  db.prepare("INSERT INTO sms_scheduled (user_id, user_name, real, list_id, list_name, campus, text, people, parts, send_at, phone) VALUES (?, ?, ?, '', '', '', ?, 1, ?, ?, ?)")
    .run(user.id, user.name || user.email, isReal() ? 1 : 0, text, m.parts, when, phone);
  return { ok: true };
}

async function runOne(row) {
  const kind = row.real ? (row.phone ? 'test' : 'real') : 'simulated';
  // No sale: pasa al historial con el motivo
  const fail = (msg) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      if (db.prepare('DELETE FROM sms_scheduled WHERE id = ?').run(row.id).changes) {
        db.prepare("INSERT INTO sms_sends (user_id, user_name, kind, list_name, campus, people, parts, text, sms, scheduled, status, response) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'error', ?)")
          .run(row.user_id, row.user_name, kind, row.list_name, row.campus, row.people, row.parts, row.text, row.sms, msg);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  };
  if (Date.now() > row.send_at + LATE_MS) return fail(row.error || 'La web estaba parada a esa hora');
  if (row.real && !row.phone && isNight(Date.now()) && !isNight(row.send_at)) return fail(row.error || 'Se había hecho de noche');
  try {
    const { phones, names } = row.phone ? { phones: [row.phone], names: new Map([[row.phone, cleanName(row.user_name)]]) } : row.phones ? await readCsv(JSON.parse(row.phones)) : await readRecipients(row.list_id, row.campus);
    const m = measure(withName(row.text, 'Ana'));
    const size = sizeUp(row.text, m, phones, names);
    const check = () => {
      // Se mira todo otra vez justo antes: usuario, modo y topes de ahora
      const user = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(row.user_id);
      if (!user) throw Object.assign(bad('El usuario ya no está activo'), { final: true });
      if (!row.phone && user.sms_campus && user.sms_campus !== row.campus) throw Object.assign(bad('El usuario ya no puede enviar a esta ciudad'), { final: true });
      if (!!row.real !== isReal()) throw Object.assign(bad(row.real ? 'La web estaba en modo SIMULADO' : 'Se programó en SIMULADO y la web está en REAL'), { final: true });
      if (phones.length > row.people * 1.2 + 10) throw Object.assign(bad(`La lista ha crecido mucho: ${phones.length} personas en vez de ${row.people}`), { final: true });
      if (row.real && checkDaily(user, size.sms).tests >= TESTS_PER_DAY && row.phone) throw bad(`Ya has hecho ${TESTS_PER_DAY} pruebas hoy`);
    };
    check();
    if (row.real) await checkSpend(null, size.sms);
    await deliver({ id: row.user_id, name: row.user_name }, kind, { phones, names, size, text: row.text, m, list: row.list_name, campus: row.campus, scheduledId: row.id, check });
  } catch (err) {
    // Si el envío ya había empezado, la fila no existe y el resultado está en el historial
    if (err.final) fail(err.message);
    else db.prepare('UPDATE sms_scheduled SET error = ? WHERE id = ?').run(pcoError(err), row.id);
  }
}

/** Envía lo que ya toca. Quien reclama la fila la tiene 10 minutos; si no llega a enviar, se reintenta. */
async function runDue() {
  for (;;) {
    const now = Date.now();
    const row = db.prepare(`UPDATE sms_scheduled SET status = 'working', claimed_at = ? WHERE id = (
      SELECT id FROM sms_scheduled WHERE send_at <= ? AND (status = 'pending' OR (status = 'working' AND claimed_at < ?)) ORDER BY send_at LIMIT 1) RETURNING *`).get(now, now, now - RETRY_MS);
    if (!row) return;
    await runOne(row);
  }
}
let running = false;
function startScheduler() {
  setInterval(() => {
    if (running) return;
    running = true;
    runDue().catch((err) => console.error('Programados:', err.message)).finally(() => { running = false; });
  }, 20000).unref();
}

/** Los admins ven todos; los demás, los suyos */
const mine = (user) => (user.is_admin ? ['1 = 1', []] : ['user_id = ?', [user.id]]);
async function scheduled(user) {
  const [where, args] = mine(user);
  const rows = db.prepare(`SELECT id, user_name, real, phone, list_name, campus, people, parts, COALESCE(sms, people * parts) AS sms, text, send_at, status, error FROM sms_scheduled WHERE ${where} ORDER BY send_at`).all(...args);
  return Promise.all(rows.map(async (r) => ({ ...r, cost: (await costOf(r.sms)).eur })));
}
function removeScheduled(user, id) {
  const [where, args] = mine(user);
  if (!db.prepare(`DELETE FROM sms_scheduled WHERE id = ? AND ${where}`).run(Number(id), ...args).changes) throw bad('Ya no está programado: puede que se haya enviado. Míralo en el historial.', 404);
  return { ok: true };
}

/** Últimos envíos: los admins ven todos; los demás, los suyos */
function history(user) {
  const cols = `id, user_name, kind, list_name, campus, people, parts, text, status, response, cost, COALESCE(sms, people * parts) AS sms, created_at,
  (SELECT COUNT(*) FROM sms_acks a WHERE a.send_id = sms_sends.id AND a.state = 'ok') AS delivered,
  (SELECT COUNT(*) FROM sms_acks a WHERE a.send_id = sms_sends.id AND a.state = 'ko') AS failed`;
  return user.is_admin
    ? db.prepare(`SELECT ${cols} FROM sms_sends WHERE hidden = 0 ORDER BY id DESC LIMIT 100`).all()
    : db.prepare(`SELECT ${cols} FROM sms_sends WHERE hidden = 0 AND user_id = ? ORDER BY id DESC LIMIT 100`).all(user.id);
}

/** Quita el envío del historial y borra su texto. Los números siguen contando para el tope diario. */
function removeSend(user, id) {
  const [where, args] = mine(user);
  if (!db.prepare(`UPDATE sms_sends SET hidden = 1, text = '', list_name = '', response = '' WHERE id = ? AND hidden = 0 AND status != 'sending' AND ${where}`).run(Number(id), ...args).changes) throw bad('No se puede borrar: ya no existe o se está enviando', 404);
  db.prepare('DELETE FROM sms_acks WHERE send_id = ?').run(Number(id));
  return { ok: true };
}
/** Móviles a los que no llegó un envío propio (o cualquiera, si es admin) */
function failedPhones(user, id) {
  const [where, args] = mine(user);
  if (!db.prepare(`SELECT 1 FROM sms_sends WHERE id = ? AND hidden = 0 AND ${where}`).get(Number(id), ...args)) throw bad('Ese envío ya no existe', 404);
  return acks.failed(id);
}

module.exports = { failedPhones, balance, rate, schedule, scheduleTest, scheduled, removeScheduled, removeSend, runDue, startScheduler, setPrice, price, catalog, overview, startCalc, calcStatus, send, sendTest, history, isReal, setReal, spanishMobile, _test: { spanishMobile, pickRecipients } };
