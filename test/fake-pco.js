// Planning Center simulado (lo justo que usa la app).
const http = require('http');

const CAMPUSES = [{ id: '1', name: 'Barcelona' }, { id: '2', name: 'Madrid' }, { id: '3', name: 'Valencia' }];
const CONSENT_FIELD = '924396';

function createFakePco() {
  const people = Array.from({ length: 240 }, (_, i) => ({
    id: String(100000 + i), campus: CAMPUSES[i % 3].id, sms: i % 10 !== 1,
    phone: i % 7 === 0 ? '' : `+34 6${String(10000000 + i * 7919).slice(-8)}`,
  }));
  const state = {
    people,
    lists: [
      { id: '1', name: 'Todos', members: people.map((p) => p.id) },
      { id: '2', name: '(BCN) COMPLETADO Bases 1', members: people.filter((p) => p.campus === '1').map((p) => p.id) },
      { id: '3', name: 'Grupo de Alabanza', members: people.slice(0, 30).map((p) => p.id) },
    ],
  };
  const person = (p) => ({
    type: 'Person', id: p.id, attributes: { status: p.status || 'active', child: !!p.child },
    relationships: {
      phone_numbers: { data: p.phone ? [{ type: 'PhoneNumber', id: `t${p.id}` }] : [] },
      field_data: { data: [{ type: 'FieldDatum', id: `s${p.id}` }] },
      primary_campus: { data: p.campus ? { type: 'Campus', id: p.campus } : null },
    },
  });
  const campusResources = CAMPUSES.map((c) => ({ type: 'Campus', id: c.id, attributes: { name: c.name } }));
  const included = (data) => [...campusResources, ...data.flatMap((r) => {
    const p = state.people.find((x) => x.id === r.id);
    return [
      { type: 'PhoneNumber', id: `t${p.id}`, attributes: { number: p.phone, primary: true, location: 'Mobile' } },
      { type: 'FieldDatum', id: `s${p.id}`, attributes: { value: String(p.sms) }, relationships: { field_definition: { data: { type: 'FieldDefinition', id: CONSENT_FIELD } } } },
    ];
  })];

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const json = (status, body) => (res.writeHead(status, { 'Content-Type': 'application/json' }), res.end(JSON.stringify(body)));
    const page = (items, inc = () => []) => {
      const per = Number(url.searchParams.get('per_page')) || 25;
      const offset = Number(url.searchParams.get('offset')) || 0;
      const data = items.slice(offset, offset + per);
      const next = new URL(url);
      next.searchParams.set('offset', offset + per);
      json(200, { data, included: inc(data), links: { next: offset + per < items.length ? next.toString() : null } });
    };
    if (!String(req.headers.authorization || '').startsWith('Basic ')) return json(401, { errors: [{ detail: 'Sin credenciales' }] });
    if (url.pathname === '/people/v2/campuses') return page(campusResources);
    if (url.pathname === '/people/v2/lists') return page(state.lists.map((l) => ({ type: 'List', id: l.id, attributes: { name: l.name, total_people: l.members.length } })));
    const list = state.lists.find((l) => url.pathname === `/people/v2/lists/${l.id}/people`);
    if (list) return page(list.members.map((id) => person(state.people.find((p) => p.id === id))), included);
    json(404, { errors: [{ title: 'Not Found' }] });
  });
  return {
    state,
    listen: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`))),
    close: () => new Promise((resolve) => (server.closeAllConnections(), server.close(resolve))),
  };
}

module.exports = { createFakePco };
