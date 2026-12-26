const test = require('node:test');
const assert = require('node:assert');

Object.assign(process.env, { NODE_ENV: 'test', SESSION_SECRET: 'test-'.repeat(10), DB_PATH: ':memory:', ADMIN_EMAIL: 'admin@x.es', ADMIN_PASSWORD: 'secreta', PCO_APP_ID: 'x', PCO_SECRET: 'y' });
const { createFakePco } = require('./fake-pco');
const { createFakeLabs } = require('./fake-labs');
const config = require('../src/config');
const { clean, measure, cleanName, withName } = require('../public/text');
config.quiet = [24, 0]; // las pruebas no dependen de la hora

test('texto: tildes, límites y partes', () => {
  assert.strictEqual(clean(' Reunión “hoy”… ', true), 'Reunion "hoy"...');
  assert.strictEqual(clean('Reunión', false), 'Reunión');
  const m = (t) => { const x = measure(t); return [x.length, x.max, x.parts, x.unicode]; };
  assert.deepStrictEqual(m('ñé¿¡'.repeat(40)), [160, 160, 1, false]);
  assert.deepStrictEqual(m('a'.repeat(161)), [161, 306, 2, false]);
  assert.deepStrictEqual(m('á'.repeat(70)), [70, 70, 1, true]);
  assert.deepStrictEqual(m('á'.repeat(135)), [135, 201, 3, true]);
  assert.strictEqual(measure('5€').length, 3);
});

test('nombres', () => {
  assert.deepStrictEqual(['  JOSÉ  luis', 'maría', 'João', 'Íñigo', '李', '%x{y}', 'Mari-Carmen', 'McKay'].map(cleanName), ['José luis', 'Maria', 'Joao', 'Iñigo', '', 'Xy', 'Mari-Carmen', 'McKay']);
  assert.strictEqual(cleanName('Maria de los Angeles Inmaculada'), 'Maria de los Angeles');
  assert.strictEqual(withName('Hola { Nombre }, {nombre}', "$&"), 'Hola $&, $&');
  assert.strictEqual(withName('Hola {nombre}', ''), 'Hola familia');
});

test('móviles españoles', () => {
  const { spanishMobile } = require('../src/sms')._test;
  for (const n of ['600 100 200', '+34 600-100-200', '0034600100200']) assert.strictEqual(spanishMobile(n), '34600100200');
  for (const n of ['931234567', '+44 7700 900123', '', null, '700100200']) assert.strictEqual(spanishMobile(n), null);
});

test('SMS de principio a fin', async (t) => {
  const pco = createFakePco();
  const labs = createFakeLabs();
  config.pco.base = await pco.listen();
  Object.assign(config.labs, { base: await labs.listen(), user: 'u', token: 't' });
  const { app } = require('../server');
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { server.close(); await pco.close(); await labs.close(); });

  const session = async (email, password) => {
    let cookie = '';
    const call = async (path, method = 'GET', body) => {
      const res = await fetch(base + '/api' + path, { method, body: body && JSON.stringify(body), headers: { 'Content-Type': 'application/json', cookie } });
      if (res.headers.get('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
      return { status: res.status, body: await res.json() };
    };
    assert.strictEqual((await call('/login', 'POST', { email, password })).status, 200);
    return call;
  };
  const calc = async (call, body) => {
    const r = await call('/sms/calc', 'POST', body);
    if (r.status !== 200) return r;
    for (;;) {
      const c = await call(`/sms/calc/${r.body.id}`);
      if (c.body.state !== 'working') return { id: r.body.id, ...c };
      await new Promise((x) => setTimeout(x, 10));
    }
  };

  // Casos raros en la lista: sin permiso, menor, inactivo, fijo, repetido y sin campus
  const P = pco.state.people;
  Object.assign(P[3], { child: true, sms: true });
  Object.assign(P[6], { status: 'inactive', sms: true });
  Object.assign(P[9], { phone: '93 123 45 67', sms: true });
  Object.assign(P[12], { phone: P[15].phone, sms: true });
  P[18].campus = null;

  const admin = await session('admin@x.es', 'secreta');
  const mk = (email, extra) => admin('/users', 'POST', { email, name: email.split('@')[0], password: 'demodemo', ...extra });
  const bcn = (await mk('bcn@x.es', { campus: 'Barcelona' })).body;
  assert.deepStrictEqual([bcn.is_admin, bcn.sms_campus, bcn.sms_daily], [false, 'Barcelona', 5000]);
  for (const extra of [{ daily: -1 }, { password: 'corta' }, { email: 'mal' }, { email: 'BCN@x.es' }]) assert.strictEqual((await mk('mal@x.es', extra)).status, 400);

  // Permisos
  for (const p of ['me', 'sms', 'sms/history', 'users']) assert.strictEqual((await fetch(`${base}/api/${p}`)).status, 401);
  assert.strictEqual((await fetch(`${base}/api/logout`, { method: 'POST', headers: { origin: 'https://otra.com' } })).status, 403);
  assert.strictEqual((await fetch(`${base}/api/login`, { method: 'POST', body: '{"email":"admin@x.es","password":"mal"}', headers: { 'Content-Type': 'application/json' } })).status, 401);
  const ana = await session('bcn@x.es', 'demodemo');
  assert.strictEqual((await ana('/sms/mode', 'PUT', { real: true })).status, 403);
  assert.strictEqual((await ana('/users')).status, 403);
  const info = (await ana('/sms')).body;
  assert.deepStrictEqual([info.real, info.campuses, info.credits, info.lists.length], [false, ['Barcelona'], 5000, 3]);

  // Calcular: su ciudad manda aunque pida otra
  const msg = { list: '1', campus: 'Madrid', text: 'Reunión mañana. Baja: 600000000' };
  let c = await calc(ana, msg);
  assert.strictEqual(c.body.state, 'ready');
  assert.strictEqual(c.body.campus, 'Barcelona');
  assert.strictEqual(c.body.text, 'Reunion mañana. Baja: 600000000');
  const s = c.body.stats;
  assert.strictEqual(c.body.people + s.otherCampus + s.noConsent + s.children + s.inactive + s.noMobile + s.repeated, 240);
  assert.deepStrictEqual([s.otherCampus, s.children, s.inactive, s.repeated], [161, 1, 1, 1]);
  assert.strictEqual((await calc(admin, { ...msg, campus: 'Sin campus' })).body.people, 1);
  assert.strictEqual((await calc(admin, { ...msg, campus: null })).status, 400, 'sin ciudad no se asume «todas»');
  assert.strictEqual((await calc(admin, { ...msg, list: '999' })).status, 400);
  assert.strictEqual((await calc(admin, { ...msg, text: 'a'.repeat(460) })).status, 400);

  // Simulado: LabsMobile lo recibe con test=1; un cálculo solo sirve una vez y para quien lo hizo
  assert.strictEqual((await admin(`/sms/calc/${c.id}/send`, 'POST', {})).status, 404);
  assert.strictEqual((await ana(`/sms/calc/${c.id}/send`, 'POST', {})).body.real, false);
  assert.strictEqual(labs.state.sent.at(-1).test, 1);
  assert.strictEqual((await ana(`/sms/calc/${c.id}/send`, 'POST', {})).status, 404);

  // Cambiar a REAL invalida los cálculos hechos en simulado
  c = await calc(ana, msg);
  assert.strictEqual((await admin('/sms/mode', 'PUT', { real: true })).body.real, true);
  assert.strictEqual((await ana(`/sms/calc/${c.id}/send`, 'POST', { confirm: c.body.people })).status, 400);

  // Real: hay que confirmar el número; dos clics a la vez solo envían una vez
  c = await calc(ana, msg);
  const n = c.body.people;
  let count = labs.state.sent.length;
  assert.strictEqual((await ana(`/sms/calc/${c.id}/send`, 'POST', {})).status, 400);
  assert.strictEqual((await ana(`/sms/calc/${c.id}/send`, 'POST', { confirm: n + 1 })).status, 400);
  const twice = await Promise.all([1, 2].map(() => ana(`/sms/calc/${c.id}/send`, 'POST', { confirm: n })));
  assert.deepStrictEqual(twice.map((r) => r.status).sort(), [200, 404]);
  assert.strictEqual(labs.state.sent.length, count + 1);
  const sent = labs.state.sent.at(-1);
  assert.strictEqual(sent.test, undefined);
  assert.strictEqual(new Set(sent.recipient.map((r) => r.msisdn)).size, n);
  assert.ok(sent.recipient.every((r) => /^34[67]\d{8}$/.test(r.msisdn)));
  assert.strictEqual((await ana('/sms')).body.used, n);

  // Tope diario y saldo
  await admin(`/users/${bcn.id}`, 'PUT', { daily: n + 1 });
  c = await calc(ana, msg);
  assert.match((await ana(`/sms/calc/${c.id}/send`, 'POST', { confirm: n })).body.error, /tope diario/);
  await admin(`/users/${bcn.id}`, 'PUT', { daily: 5000 });
  const credits = labs.state.credits;
  labs.state.credits = 1;
  assert.match((await ana(`/sms/calc/${c.id}/send`, 'POST', { confirm: n })).body.error, /Falta saldo/);
  labs.state.credits = credits;

  // Error de LabsMobile (no cuenta) y respuesta perdida (sí cuenta, y no se repite sola)
  labs.state.fail = '35';
  assert.match((await ana(`/sms/calc/${c.id}/send`, 'POST', { confirm: n })).body.error, /Fallo simulado/);
  labs.state.fail = null;
  assert.strictEqual((await ana('/sms')).body.used, n);
  c = await calc(ana, msg);
  labs.state.drop = true;
  count = labs.state.sent.length;
  assert.match((await ana(`/sms/calc/${c.id}/send`, 'POST', { confirm: n })).body.error, /NO repitas/);
  labs.state.drop = false;
  assert.strictEqual(labs.state.sent.length, count + 1);
  assert.strictEqual((await ana('/sms')).body.used, n * 2);

  // Pruebas: solo móviles españoles y 10 al día
  assert.strictEqual((await ana('/sms/test', 'POST', { text: 'hola', phone: '931234567' })).status, 400);
  for (let i = 0; i < 10; i++) assert.strictEqual((await ana('/sms/test', 'POST', { text: 'hola', phone: '600100200' })).status, 200);
  assert.match((await ana('/sms/test', 'POST', { text: 'hola', phone: '600100200' })).body.error, /10 pruebas/);

  // Historial: cada uno el suyo, sin números; el admin, todo
  const log = (await ana('/sms/history')).body;
  assert.ok(log.every((r) => r.user_name === 'bcn') && !JSON.stringify(log).includes('34600100200'));
  assert.ok((await admin('/sms/history')).body.length >= log.length);

  // ---------- Corrector ----------
  const corrector = require('./fake-corrector').createFakeCorrector();
  require('../src/config').correctorBase = await corrector.listen();
  const fixed = async (text) => (await ana('/sms/correct', 'POST', { text })).body;
  let f = await fixed('hola, este domigo hay reunion a las 11h en hillsong Kids. Vienes? Os esperamos!! Info is.gd/baja');
  assert.strictEqual(f.text, 'Hola, este domingo hay reunión a las 11h en Hillsong Kids. ¿Vienes? ¡¡Os esperamos!! Info is.gd/baja');
  assert.deepStrictEqual(f.doubts, ['Kids']);
  f = await fixed('🎉 Haber si nos vemos. Marta, vienes?');
  assert.strictEqual(f.text, '🎉 A ver si nos vemos. Marta, vienes?');
  assert.strictEqual(f.doubts.length, 1);
  assert.deepStrictEqual((await fixed('Mira https://x.es/?a=1! ¿Vale? Sí.')).changes, []);
  assert.strictEqual((await ana('/sms/correct', 'POST', { text: ' ' })).status, 400);
  // Con IA: Mistral o Claude según la clave; si cambia un dato o falla, se usa el corrector sencillo
  const { ai } = require('../src/config');
  let reply = 'Tengo ganas de comer a las 11h, {nombre}. is.gd/1baja';
  let asked;
  const brain = require('node:http').createServer((req, res2) => {
    let raw = '';
    req.on('data', (d) => { raw += d; }).on('end', () => {
      asked = { url: req.url, headers: req.headers, body: JSON.parse(raw) };
      const t = `<sms>${reply}</sms>`;
      res2.writeHead(reply ? 200 : 500).end(JSON.stringify(req.url === '/v1/messages' ? { content: [{ type: 'text', text: t }] } : { choices: [{ message: { content: t } }] }));
    });
  });
  await new Promise((x) => brain.listen(0, '127.0.0.1', x));
  ai.claudeBase = ai.mistralBase = `http://127.0.0.1:${brain.address().port}`;
  const draft = 'Tengo ganas di comer a las 11h, {nombre}. is.gd/1baja';
  ai.key = 'clave-mistral';
  f = await fixed(draft);
  assert.deepStrictEqual([f.text, f.changes, f.by, asked.url, asked.headers.authorization], [reply, [['di', 'de']], 'Mistral', '/v1/chat/completions', 'Bearer clave-mistral']);
  ai.groqBase = ai.mistralBase;
  ai.key = 'gsk_x';
  f = await fixed(draft);
  assert.deepStrictEqual([f.text, f.by, asked.url, asked.body.model], [reply, 'Groq', '/openai/v1/chat/completions', 'openai/gpt-oss-120b']);
  ai.key = 'sk-ant-x';
  f = await fixed(draft);
  assert.deepStrictEqual([f.by, asked.url, asked.headers['x-api-key'], asked.body.model], ['Claude', '/v1/messages', 'sk-ant-x', 'claude-haiku-5-5']);
  reply = 'A ver si hay ganas de domingo';
  f = await fixed('Haber si hay ganas di domigo');
  assert.ok(asked.body.messages.at(-1).content.includes('A ver si hay ganas di domingo'), 'la IA recibe las faltas claras ya corregidas');
  assert.deepStrictEqual(f.changes, [['Haber', 'A ver'], ['di domigo', 'de domingo']]);
  for (const wrong of ['Tengo ganas de comer a las 12h, {nombre}. is.gd/1baja', 'Tengo ganas de comer a las 11h, Ana. is.gd/1baja', `${reply} ${'bla '.repeat(30)}`, '']) {
    reply = wrong;
    f = await fixed(draft);
    assert.deepStrictEqual([f.text, f.by], [draft, 'LanguageTool']);
    assert.match(f.note, /no ha podido/);
  }
  ai.key = '';
  brain.close();
  corrector.state.down = true;
  assert.strictEqual((await ana('/sms/correct', 'POST', { text: 'hola' })).status, 503);
  assert.strictEqual((await fetch(`${base}/api/sms/correct`, { method: 'POST' })).status, 401);
  corrector.close();

  // ---------- Coste, programados y borrar ----------
  const sms = require('../src/sms');
  const { db } = require('../src/db');
  const soon = () => new Date(Date.now() + 3600000).toISOString();
  const due = () => db.exec('UPDATE sms_scheduled SET send_at = 1 * (SELECT CAST(strftime(\'%s\', \'now\') AS INTEGER)) * 1000');
  const plan = async (call = ana) => (await call('/sms/scheduled')).body;
  assert.strictEqual((await ana('/sms/price', 'PUT', { eur: 0.05 })).status, 403);
  assert.strictEqual((await admin('/sms/price', 'PUT', { eur: 0 })).status, 400);
  assert.strictEqual((await admin('/sms/price', 'PUT', { eur: 0.05 })).body.price, 0.05);
  const book = async (extra = {}) => {
    c = await calc(ana, msg);
    return ana(`/sms/calc/${c.id}/schedule`, 'POST', { confirm: c.body.people, at: soon(), ...extra });
  };
  assert.strictEqual((await book({ at: new Date(Date.now() - 1000).toISOString() })).status, 400);
  assert.deepStrictEqual(c.body.cost, { credits: n, eur: Math.round(n * 5) / 100 });
  assert.strictEqual((await book({ confirm: 1 })).status, 400);
  assert.strictEqual((await book()).status, 200);
  count = labs.state.sent.length;
  await sms.runDue();
  assert.strictEqual(labs.state.sent.length, count, 'aún no toca');
  // Borrado: no sale; otro usuario no lo ve ni lo borra
  await mk('otro@x.es', { campus: 'Madrid' });
  const otro = await session('otro@x.es', 'demodemo');
  assert.strictEqual((await plan(otro)).length, 0);
  assert.strictEqual((await otro(`/sms/scheduled/${(await plan())[0].id}`, 'DELETE')).status, 404);
  assert.strictEqual((await ana(`/sms/scheduled/${(await plan())[0].id}`, 'DELETE')).status, 200);
  due();
  await sms.runDue();
  assert.strictEqual(labs.state.sent.length, count);
  // Sale una sola vez aunque haya dos a la vez, y respeta una baja posterior
  await book();
  due();
  const gone = P.find((p) => '34' + p.phone.replace(/\D/g, '').slice(-9) === sent.recipient[3].msisdn);
  const was = gone.sms;
  gone.sms = false;
  await Promise.all([sms.runDue(), sms.runDue()]);
  assert.strictEqual(labs.state.sent.length, count + 1);
  assert.ok(!labs.state.sent.at(-1).recipient.some((r) => r.msisdn === sent.recipient[3].msisdn));
  gone.sms = was;
  assert.strictEqual((await plan()).length, 0);
  // Sin saldo se reintenta; pasada una hora, no sale
  await book();
  due();
  const left = labs.state.credits;
  labs.state.credits = 0;
  await sms.runDue();
  assert.match((await plan())[0].error, /Falta saldo/);
  labs.state.credits = left;
  await sms.runDue();
  assert.strictEqual(labs.state.sent.length, count + 1, 'espera 10 minutos');
  db.exec('UPDATE sms_scheduled SET claimed_at = 0');
  await sms.runDue();
  assert.strictEqual(labs.state.sent.length, count + 2);
  await book();
  db.exec('UPDATE sms_scheduled SET send_at = 1');
  await sms.runDue();
  assert.strictEqual((await plan()).length, 0);
  const lost = (await ana('/sms/history')).body[0];
  assert.deepStrictEqual([lost.status, lost.response], ['error', 'La web estaba parada a esa hora']);
  // Cambiar a SIMULADO frena los reales programados
  await book();
  due();
  await admin('/sms/mode', 'PUT', { real: false });
  await sms.runDue();
  assert.strictEqual((await plan()).length, 0);
  assert.match((await ana('/sms/history')).body[0].response, /SIMULADO/);
  await admin('/sms/mode', 'PUT', { real: true });
  assert.strictEqual(labs.state.sent.length, count + 2);
  // Prueba programada: a un solo móvil, una vez, y cuenta como prueba
  assert.strictEqual((await otro('/sms/test/schedule', 'POST', { text: 'hola', phone: '931234567', at: soon() })).status, 400);
  assert.strictEqual((await otro('/sms/test/schedule', 'POST', { text: 'hola', phone: '600100200' })).status, 400);
  assert.strictEqual((await otro('/sms/test/schedule', 'POST', { text: 'hola', phone: '600100200', at: soon() })).status, 200);
  await sms.runDue();
  assert.strictEqual(labs.state.sent.length, count + 2);
  due();
  await sms.runDue();
  await sms.runDue();
  assert.strictEqual(labs.state.sent.length, count + 3);
  assert.deepStrictEqual(labs.state.sent.at(-1).recipient, [{ msisdn: '34600100200' }]);
  assert.strictEqual((await otro('/sms/history')).body[0].kind, 'test');
  assert.strictEqual((await plan(otro)).length, 0);
  // ---------- CSV ----------
  const no = P.find((x) => !x.sms && x.phone);
  const csv = { ...msg, campus: undefined, list: 'csv', fileName: 'x.csv', consent: true, phones: ['Teléfono', '600 200 300', '34600200300', '+34 600 200 301', '600200302.0', '931234567', '3,46E+10', no.phone] };
  assert.strictEqual((await calc(ana, csv)).status, 403);
  assert.strictEqual((await calc(admin, { ...csv, consent: false })).status, 400);
  assert.strictEqual((await calc(admin, { ...csv, phones: [] })).status, 400);
  assert.match((await calc(admin, { ...csv, phones: ['Hola', 'x'] })).body.error, /ningún móvil/);
  assert.match((await calc(admin, { ...csv, phones: [no.phone] })).body.error, /de baja/);
  c = await calc(admin, csv);
  assert.deepStrictEqual([c.body.people, c.body.stats], [3, { csv: true, total: 7, invalid: 2, repeated: 1, off: 1, examples: ['931234567', '3,46E+10'] }]);
  count = labs.state.sent.length;
  assert.strictEqual((await admin(`/sms/calc/${c.id}/send`, 'POST', { confirm: 3 })).status, 200);
  assert.deepStrictEqual(labs.state.sent.at(-1).recipient.map((r) => r.msisdn), ['34600200300', '34600200301', '34600200302']);
  // Programado: respeta una baja pedida después, y los móviles no se quedan guardados ni se enseñan
  c = await calc(admin, csv);
  assert.strictEqual((await admin(`/sms/calc/${c.id}/schedule`, 'POST', { confirm: 3, at: soon() })).status, 200);
  assert.ok(!JSON.stringify(await plan(admin)).includes('600200300'));
  await fetch(`${base}/api/baja`, { method: 'POST', body: new URLSearchParams({ phone: '600200301' }) });
  due();
  await sms.runDue();
  assert.deepStrictEqual(labs.state.sent.at(-1).recipient.map((r) => r.msisdn), ['34600200300', '34600200302']);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM sms_scheduled').get().n, 0);
  db.exec("DELETE FROM replies WHERE phone = '34600200301'");
  // Un archivo grande cabe
  assert.strictEqual((await calc(admin, { ...csv, phones: Array.from({ length: 9000 }, (_, i) => `+34 61${String(1000000 + i)}`) })).body.people, 9000);
  // ---------- Nombre ----------
  P[27].first = 'Maximiliano';
  const text = (n) => `Hola {nombre} ${'a'.repeat(n)}`;
  assert.strictEqual((await calc(admin, { ...csv, text: 'Hola {nombre}' })).body.error.includes('segunda columna'), true);
  assert.strictEqual((await calc(admin, { ...csv, text: 'Hola {apellido}' })).status, 400);
  assert.strictEqual((await calc(admin, { ...csv, text: 'A las [hora]' })).status, 400);
  c = await calc(admin, { ...csv, text: text(148), phones: [['Móvil', 'Nombre'], ['600200300', 'EVA'], ['600200301', 'Maximiliano'], '600200302'] });
  assert.deepStrictEqual([c.body.people, c.body.parts, c.body.sms, c.body.longer, c.body.unnamed], [3, 1, 5, 2, 1]);
  assert.strictEqual(c.body.cost.credits, 5);
  assert.strictEqual((await admin(`/sms/calc/${c.id}/schedule`, 'POST', { confirm: 3, at: soon() })).status, 200);
  assert.strictEqual((await plan(admin))[0].sms, 5);
  due();
  await sms.runDue();
  let out = labs.state.sent.at(-1);
  assert.match(out.message, /^Hola %name% a+$/);
  assert.strictEqual(out.long, 1);
  assert.deepStrictEqual(out.parameters, [['34600200300', 'Eva'], ['34600200301', 'Maximiliano'], ['34600200302', 'familia']].map(([msisdn, value]) => ({ name: { msisdn, value } })));
  c = await calc(admin, { ...msg, list: '1', campus: '', text: 'Hola {nombre}' });
  assert.strictEqual(c.body.unnamed, 0);
  assert.strictEqual((await admin(`/sms/calc/${c.id}/send`, 'POST', { confirm: c.body.people })).status, 200);
  assert.strictEqual(labs.state.sent.at(-1).parameters.length, c.body.people);

  // ---------- Entregas ----------
  const top = async (call = admin) => (await call('/sms/history')).body[0];
  const ackUrl = new URL(labs.state.sent.at(-1).ackurl);
  assert.strictEqual(ackUrl.origin, 'https://sms.iglesiahillsong.com');
  const ack = (q, path = ackUrl.pathname) => fetch(`${base}${path}?${new URLSearchParams({ subid: 'x', ...q })}`).then((x) => x.status);
  assert.strictEqual(await ack({ msisdn: '34600000001', acklevel: 'handset', status: 'ok' }, ackUrl.pathname.replace(/.$/, (x) => (x === '0' ? '1' : '0'))), 404);
  assert.strictEqual(await ack({ msisdn: '34600000001', acklevel: 'operator', status: 'ok', desc: 'DELIVRD' }), 200);
  assert.deepStrictEqual([(await top()).delivered, (await top()).failed], [0, 0]);
  for (let i = 0; i < 2; i++) await ack({ msisdn: '34600000001', acklevel: 'handset', status: 'ok', desc: 'DELIVRD' });
  await ack({ msisdn: '34600000002', acklevel: 'error', status: 'ko', desc: 'UNDELIV' });
  await ack({ msisdn: '34600000001', acklevel: 'error', status: 'ko', desc: 'EXPIRED' });
  const sendId = (await top()).id;
  assert.deepStrictEqual([(await top()).delivered, (await top()).failed], [1, 1]);
  assert.deepStrictEqual((await admin(`/sms/history/${sendId}/failed`)).body, [{ phone: '34600000002', detail: 'UNDELIV' }]);
  assert.strictEqual((await otro(`/sms/history/${sendId}/failed`)).status, 404);
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM sms_acks').all()).includes('34600000001'));

  // ---------- Noche ----------
  config.quiet = [0, 0];
  c = await calc(admin, csv);
  let res = await admin(`/sms/calc/${c.id}/send`, 'POST', { confirm: 3 });
  assert.deepStrictEqual([res.status, res.body.ask], [409, 'night']);
  assert.strictEqual((await admin(`/sms/calc/${c.id}/schedule`, 'POST', { confirm: 3, at: soon() })).body.ask, 'night');
  assert.strictEqual((await admin(`/sms/calc/${c.id}/send`, 'POST', { confirm: 3, night: true })).status, 200);
  config.quiet = [24, 0];

  // ---------- Plantillas ----------
  const tpls = async (call) => (await call('/sms/templates')).body;
  const one = async (call, name) => (await tpls(call)).find((x) => x.name === name);
  assert.deepStrictEqual([(await tpls(admin)).length, (await tpls(admin)).every((x) => x.mine), (await tpls(ana)).some((x) => x.mine)], [5, true, false]);
  assert.strictEqual((await ana('/sms/templates', 'POST', { name: 'Domingo', text: 'Hola' })).status, 200);
  const tpl = await one(ana, 'Domingo');
  assert.deepStrictEqual([tpl.mine, (await one(otro, 'Domingo')).mine], [true, false]);
  assert.strictEqual((await otro('/sms/templates', 'POST', { name: 'domingo', text: 'Otro', replace: true })).status, 409);
  res = await ana('/sms/templates', 'POST', { name: 'DOMINGO', text: 'Nuevo' });
  assert.deepStrictEqual([res.status, res.body.ask], [409, 'replace']);
  assert.strictEqual((await ana('/sms/templates', 'POST', { name: 'domingo', text: 'Nuevo', replace: true })).status, 200);
  assert.strictEqual((await one(ana, 'Domingo')).text, 'Nuevo');
  const edit = (call, body) => call(`/sms/templates/${tpl.id}`, 'PUT', body).then((x) => x.status);
  assert.deepStrictEqual([await edit(otro, { name: 'X', text: 'x' }), await edit(ana, { name: 'bienvenida', text: 'x' }), await edit(ana, { name: '', text: 'x' }), await edit(ana, { name: 'DOMINGO', text: 'a' }), await edit(admin, { name: 'Domingos', text: 'b' })], [404, 409, 400, 200, 200]);
  assert.strictEqual((await one(ana, 'Domingos')).text, 'b');
  assert.strictEqual((await otro(`/sms/templates/${tpl.id}`, 'DELETE')).status, 404);
  assert.strictEqual((await ana(`/sms/templates/${tpl.id}`, 'DELETE')).status, 200);
  assert.strictEqual((await admin(`/sms/templates/${(await one(admin, 'Bienvenida')).id}`, 'DELETE')).body.length, 4);

  // ---------- Copia de seguridad ----------
  assert.strictEqual((await ana('/backup')).status, 403);
  assert.strictEqual((await fetch(`${base}/api/backup`)).status, 401);
  const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"email":"admin@x.es","password":"secreta"}' });
  const file = await fetch(`${base}/api/backup`, { headers: { cookie: login.headers.get('set-cookie').split(';')[0] } });
  assert.match(file.headers.get('content-disposition'), /sms-copia-.*\.db/);
  const fs = require('node:fs');
  const path = require('node:path');
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'prueba-'));
  fs.writeFileSync(path.join(tmp, 'c.db'), Buffer.from(await file.arrayBuffer()));
  const { DatabaseSync } = require('node:sqlite');
  const copy = new DatabaseSync(path.join(tmp, 'c.db'));
  for (const table of ['users', 'sms_sends', 'replies', 'templates']) assert.deepStrictEqual(copy.prepare(`SELECT * FROM ${table} ORDER BY id`).all(), db.prepare(`SELECT * FROM ${table} ORDER BY id`).all());
  assert.strictEqual(copy.prepare("SELECT COUNT(*) AS n FROM settings WHERE key = 'session_secret'").get().n, 0);
  copy.close();
  fs.rmSync(tmp, { recursive: true });

  // ---------- Avisos ----------
  const alerts = require('../src/alerts');
  assert.strictEqual((await ana('/sms')).body.notices, undefined);
  assert.strictEqual((await ana('/sms/alerts', 'PUT', { email: 'a@b.es' })).status, 403);
  assert.strictEqual((await admin('/sms/alerts', 'PUT', { email: 'mal' })).status, 400);
  assert.deepStrictEqual((await admin('/sms/alerts', 'PUT', { email: 'a@b.es' })).body, { ready: false, email: 'a@b.es', sent: false });
  const mails = [];
  const smtp = require('node:net').createServer((sock) => {
    let data = null;
    sock.write('220 x\r\n');
    sock.on('error', () => {}).on('data', (d) => {
      for (const line of String(d).split('\r\n')) {
        if (data !== null) { if (line === '.') { mails.push(data); data = null; sock.write('250 ok\r\n'); } else data += line + '\n'; } else if (/^EHLO/.test(line)) sock.write('250-x\r\n250 AUTH PLAIN\r\n');
        else if (/^AUTH/.test(line)) sock.write('235 ok\r\n');
        else if (/^DATA/.test(line)) { data = ''; sock.write('354 ok\r\n'); } else if (/^QUIT/.test(line)) sock.end('221 x\r\n');
        else if (line) sock.write('250 ok\r\n');
      }
    });
  });
  await new Promise((x) => smtp.listen(0, '127.0.0.1', x));
  Object.assign(config.smtp, { host: '127.0.0.1', port: smtp.address().port, user: 'u@x.es', pass: 'p', plain: true });
  assert.strictEqual((await admin('/sms/alerts', 'PUT', { email: 'a@b.es' })).body.sent, true);
  labs.state.credits = 20;
  const types = (await admin('/sms')).body.notices.map((n) => n.type);
  assert.ok(types.includes('credits') && types.includes('failed'));
  await alerts.check();
  await alerts.check();
  assert.strictEqual(mails.length, 2, 'prueba + un solo aviso');
  labs.state.credits = 5000;
  await alerts.check();
  labs.state.credits = 20;
  await alerts.check();
  assert.strictEqual(mails.length, 3, 'vuelve a avisar si vuelve a bajar');
  // Programados sin saldo: email al programar, otro el día antes, y se olvida al recargar
  labs.state.credits = 104;
  db.exec('DELETE FROM sms_scheduled');
  const days = (n) => new Date(Date.now() + n * 86400000).toISOString();
  for (const at of [days(3), days(2)]) {
    c = await calc(admin, { ...csv, phones: Array.from({ length: 100 }, (_, i) => String(600300000 + i)) });
    assert.strictEqual((await admin(`/sms/calc/${c.id}/schedule`, 'POST', { confirm: 100, at })).status, 200);
  }
  const short = async () => (await admin('/sms')).body.notices.filter((n) => n.type.startsWith('short'));
  assert.match((await short()).map((n) => n.text).join('|'), /^Faltan 96 créditos para el envío del .* \(CSV: x\.csv\)\. Recarga/);
  await alerts.check();
  await alerts.check();
  assert.strictEqual(mails.length, 4);
  assert.match(mails[3].replace(/=\n/g, ''), /96 cr/);
  db.prepare("UPDATE sms_scheduled SET send_at = ? WHERE send_at = (SELECT MAX(send_at) FROM sms_scheduled)").run(Date.now() + 5 * 3600000);
  db.prepare("UPDATE sms_scheduled SET send_at = ? WHERE send_at = (SELECT MAX(send_at) FROM sms_scheduled)").run(Date.now() + 6 * 3600000);
  await alerts.check();
  await alerts.check();
  assert.strictEqual(mails.length, 5, 'otro el día antes');
  labs.state.credits = 200;
  await alerts.check();
  assert.strictEqual((await short()).length, 0);
  labs.state.credits = 150;
  await alerts.check();
  assert.strictEqual(mails.length, 6);
  db.exec('DELETE FROM sms_scheduled');

  labs.state.credits = 50000;
  smtp.close();

  // Borrar del historial no devuelve tope diario
  const { used } = (await ana('/sms')).body;
  const last = (await ana('/sms/history')).body.find((x) => x.status === 'accepted');
  assert.ok(last.cost > 0);
  assert.strictEqual((await otro(`/sms/history/${last.id}`, 'DELETE')).status, 404);
  assert.strictEqual((await ana(`/sms/history/${last.id}`, 'DELETE')).status, 200);
  assert.ok(!(await admin('/sms/history')).body.some((r) => r.id === last.id));
  assert.strictEqual((await ana('/sms')).body.used, used);

  // ---------- Respuestas ----------
  const inbound = (token, body) => fetch(`${base}/api/inbound/${token}`, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.status);
  assert.strictEqual((await ana('/replies')).status, 403);
  const { inboundPath } = (await admin('/replies')).body;
  const token = inboundPath.split('/').pop();
  assert.ok(token.length >= 40);
  assert.strictEqual(await inbound('malo', { msisdn: '1', message: 'x' }), 404);
  const [A, B, D] = [P[20], P[23], P[26]]; // con móvil y permiso
  for (const p of [A, B, D]) p.sms = true;
  B.phone = A.phone; // comparten móvil
  D.perms = 'editor';
  const num = (p) => p.phone.replace(/\D/g, '');
  const say = (p, message, timestamp = '2026-12-23 10:00:00') => inbound(token, { inbound_number: '1', msisdn: num(p), message, timestamp });
  assert.strictEqual(await say(A, 'BAJA'), 200);
  assert.strictEqual(await say(A, 'BAJA'), 200); // repetido por LabsMobile
  let inbox = (await admin('/replies')).body.pending;
  assert.strictEqual(inbox.length, 1);
  assert.strictEqual((await admin('/me')).body.pending, 1);
  assert.deepStrictEqual((await admin(`/replies/${inbox[0].id}/people`)).body.map((p) => p.id), [A.id, B.id]);

  // Sin permiso de Editor: avisa y la respuesta sigue pendiente
  pco.state.readOnly = true;
  assert.strictEqual((await admin(`/replies/${inbox[0].id}/sms-off`, 'POST')).status, 502);
  pco.state.readOnly = false;
  assert.strictEqual((await admin('/replies')).body.pending.length, 1);
  assert.strictEqual((await admin(`/replies/${inbox[0].id}/sms-off`, 'POST')).status, 200);
  assert.deepStrictEqual([A.sms, B.sms, A.status], [false, false, undefined]);
  assert.strictEqual((await admin(`/replies/${inbox[0].id}/sms-off`, 'POST')).status, 404);

  // Baja completa: solo la persona elegida, y nunca alguien con permisos en PCO
  await say(A, 'Ya no voy a la iglesia');
  let [r] = (await admin('/replies')).body.pending;
  assert.strictEqual((await admin(`/replies/${r.id}/inactivate`, 'POST', {})).status, 400);
  assert.strictEqual((await admin(`/replies/${r.id}/inactivate`, 'POST', { person: D.id })).status, 400);
  assert.strictEqual((await admin(`/replies/${r.id}/inactivate`, 'POST', { person: A.id })).status, 200);
  assert.deepStrictEqual([A.status, B.status], ['inactive', undefined]);
  await say(D, 'baja');
  [r] = (await admin('/replies')).body.pending;
  assert.match((await admin(`/replies/${r.id}/inactivate`, 'POST', { person: D.id })).body.error, /tiene permisos/);
  assert.strictEqual(D.status, undefined);

  // Si la búsqueda de PCO devolviera a todo el mundo, solo se toca a quien tiene ese móvil
  pco.state.badSearch = true;
  assert.deepStrictEqual((await admin(`/replies/${r.id}/people`)).body.map((p) => p.id), [D.id]);
  pco.state.badSearch = false;

  // Ignorar borra; un número desconocido no toca nada
  assert.strictEqual((await admin(`/replies/${r.id}`, 'DELETE')).status, 200);
  await inbound(token, { msisdn: '34699999999', message: '¿Quién sois?' });
  [r] = (await admin('/replies')).body.pending;
  const patches = pco.state.patches.length;
  assert.strictEqual((await admin(`/replies/${r.id}/sms-off`, 'POST')).status, 404);
  assert.strictEqual(pco.state.patches.length, patches);
  const end = (await admin('/replies')).body;
  assert.deepStrictEqual([end.pending.length, end.done.map((x) => x.status).sort()], [1, ['inactive', 'sms_off']]);

  // Baja por la web: pública, sin duplicar, y no recibe nada mientras se revisa
  const baja = (body) => fetch(`${base}/api/baja`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((x) => x.status);
  assert.match(await (await fetch(`${base}/b`)).text(), /Dejar de recibir SMS/);
  const E = P[27];
  E.sms = true;
  const before = (await calc(admin, msg)).body.people;
  assert.strictEqual(await baja({ phone: '931234567' }), 400);
  assert.strictEqual(await baja({ phone: E.phone, comment: 'Gracias' }), 200);
  assert.strictEqual(await baja({ phone: E.phone }), 200);
  const web = (await admin('/replies')).body.pending.filter((x) => x.source === 'web');
  assert.deepStrictEqual(web.map((x) => x.message), ['Gracias']);
  c = await calc(admin, msg);
  const inMsg = E.campus === '2' ? 1 : 0;
  assert.deepStrictEqual([c.body.people, c.body.stats.asked], [before - inMsg, inMsg]);
  assert.strictEqual((await calc(admin, { ...msg, campus: '' })).body.stats.asked, 1);
  assert.strictEqual((await admin(`/replies/${web[0].id}/sms-off`, 'POST')).status, 200);
  assert.strictEqual(E.sms, false);
  // Sin JavaScript (formulario normal) y con un origen raro también se guarda
  const plain = await fetch(`${base}/api/baja`, { method: 'POST', headers: { origin: 'null' }, body: new URLSearchParams({ phone: '600 000 001', comment: '' }) });
  assert.match(await plain.text(), /Hecho/);
  assert.ok((await admin('/replies')).body.pending.some((x) => x.phone === '34600000001'));
  for (let i = 0; i < 100; i++) await baja({ phone: 'x' });
  assert.strictEqual(await baja({ phone: E.phone }), 429);

  // El administrador no se puede desactivar ni borrar; desactivar a alguien lo echa al momento
  const adminId = (await admin('/users')).body.users.find((u) => u.is_admin).id;
  assert.strictEqual((await admin(`/users/${adminId}`, 'PUT', { active: false, campus: 'Madrid' })).body.active, true);
  assert.strictEqual((await admin(`/users/${adminId}`, 'DELETE')).status, 400);
  assert.strictEqual((await ana('/me/password', 'POST', { current: 'demodemo', next: 'nueva-clave' })).status, 200);
  assert.strictEqual((await ana('/sms')).status, 200);
  await admin(`/users/${bcn.id}`, 'PUT', { active: false });
  assert.strictEqual((await ana('/sms')).status, 401);
  assert.strictEqual((await admin(`/users/${bcn.id}`, 'DELETE')).status, 200);
  assert.ok((await admin('/sms/history')).body.some((r) => r.user_name === 'bcn'), 'sus envíos se conservan');
});
