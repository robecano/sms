// LanguageTool simulado: unas pocas reglas con la forma de las respuestas reales
const http = require('http');
const RULES = [[/\bdomigo\b/g, ['domingo', 'dominó'], 'MORFOLOGIK_RULE_ES'], [/\breunion\b/g, ['reunión'], 'MORFOLOGIK_RULE_ES'], [/\bhillsong\b/gi, ['millón', 'sillón'], 'MORFOLOGIK_RULE_ES'], [/\bKids\b/g, ['Kips'], 'MORFOLOGIK_RULE_ES'], [/\bHaber si\b/g, ['A ver si'], 'HABER_AVER'], [/\d+h\b/g, ['11 h'], 'SPACE_UNITIES'], [/\bbaja\b/g, ['bajá'], 'MORFOLOGIK_RULE_ES'], [/^hola/g, ['Hola'], 'UPPERCASE_SENTENCE_START']];
exports.createFakeCorrector = () => {
  const state = { down: false };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; }).on('end', () => {
      const text = new URLSearchParams(raw).get('text') || '';
      const matches = RULES.flatMap(([re, values, id]) => [...text.matchAll(re)].map((m) => ({ offset: m.index, length: m[0].length, replacements: values.map((value) => ({ value })), rule: { id } })));
      res.writeHead(state.down ? 503 : 200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ matches }));
    });
  });
  return { state, listen: () => new Promise((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${server.address().port}`))), close: () => server.close() };
};
