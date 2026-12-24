// LabsMobile simulado: saldo y envíos (no manda nada).
const http = require('http');

function createFakeLabs() {
  const state = { credits: 5000, sent: [], fail: null, drop: false };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const json = (status, body) => (res.writeHead(status, { 'Content-Type': 'application/json' }), res.end(JSON.stringify(body)));
      if (!String(req.headers.authorization || '').startsWith('Basic ')) return json(401, { code: '401', message: 'Unauthorized' });
      if (req.url === '/json/balance') return json(200, { code: 0, credits: String(state.credits) });
      if (req.url === '/json/prices') return json(200, { ES: { isocode: 'ES', prefix: '34', name: 'Spain', credits: 1 } });
      if (req.url !== '/json/send') return json(404, { code: '404' });
      const body = JSON.parse(raw);
      state.sent.push(body);
      if (state.drop) return req.socket.destroy();
      if (state.fail) return json(400, { subid: 'x', code: state.fail, message: 'Fallo simulado' });
      if (!body.test) state.credits -= body.recipient.length;
      json(200, { subid: `s${state.sent.length}`, code: '0', message: 'Message has been successfully sent.' });
    });
  });
  return {
    state,
    listen: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`))),
    close: () => new Promise((resolve) => (server.closeAllConnections(), server.close(resolve))),
  };
}

module.exports = { createFakeLabs };
