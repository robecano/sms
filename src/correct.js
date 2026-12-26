// Corrector del mensaje: la API gratuita de LanguageTool (20 peticiones por minuto; solo se usa al pulsar el botón)
// y después, si hay clave, una IA (ver ai.js).
const config = require('./config');
const ai = require('./ai');
const { limiter } = require('./auth');

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const DOWN = 'El corrector no responde ahora. Prueba más tarde; tu mensaje no ha cambiado.';
const minute = limiter(15, 60000);
const IGNORED = new Set(['SPACE_UNITIES']); // «11h» → «11 h»: gasta caracteres y se entiende igual
const FIXED = { hillsong: 'Hillsong' };     // nombres propios que el diccionario no conoce
const LINKS = /\{[^}]*\}|\[[^\]]*\]|\S+@\S+|(?:https?:\/\/|www\.)\S+|\b[\w-]+(?:\.[\w-]+)+(?:\/\S*)?/g;

const plain = (s) => s.normalize('NFD').replace(/[\u0300\u0301]/g, '').toLowerCase();
function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** Aplica lo seguro. Lo dudoso (nombres, palabras muy distintas) se devuelve sin tocar. */
function applyMatches(text, matches) {
  const links = [...text.matchAll(LINKS)].map((m) => [m.index, m.index + m[0].length]);
  const changes = [];
  const doubts = [];
  let out = '';
  let at = 0;
  for (const m of [...matches].sort((a, b) => a.offset - b.offset)) {
    const end = m.offset + m.length;
    if (m.offset < at || IGNORED.has(m.rule?.id) || links.some(([a, b]) => m.offset < b && end > a)) continue;
    const from = text.slice(m.offset, end);
    let to = m.replacements?.[0]?.value;
    if (/^MORFOLOGIK/.test(m.rule?.id || '')) {
      const known = FIXED[from.toLowerCase()];
      if (known) to = known;
      else {
        const far = to === undefined || distance(plain(from), plain(to)) > (from.length > 5 ? 2 : 1);
        // Con mayúscula puede ser un nombre: solo se le ponen las tildes
        const name = /^\p{Lu}/u.test(from) && to !== undefined && plain(from) !== plain(to);
        if (far || name) { doubts.push(from); continue; }
      }
    }
    if (to === undefined || to === from) continue;
    out += text.slice(at, m.offset) + to;
    at = end;
    changes.push([from, to]);
  }
  return { text: out + text.slice(at), changes, doubts };
}

/** Pone ¿ y ¡ al principio de la frase. Si hay comas no se sabe dónde empieza: solo avisa. */
function openMarks(text) {
  const changes = [];
  const doubts = [];
  const links = [...text.matchAll(LINKS)].map((m) => [m.index, m.index + m[0].length]);
  const inLink = (i) => links.some(([a, b]) => i >= a && i < b);
  let start = 0;
  let out = '';
  for (let i = 0; i < text.length; i++) {
    if (!/[.!?\n]/.test(text[i]) || inLink(i)) continue;
    let end = i + 1;
    while (/[.!?]/.test(text[end] || '')) end++;
    const marks = text.slice(i, end);
    let sentence = text.slice(start, end);
    const open = /^\?+$/.test(marks) ? '¿' : /^!+$/.test(marks) ? '¡' : '';
    const words = sentence.slice(0, sentence.length - marks.length);
    if (open && /\p{L}/u.test(words) && !/[¿¡]/.test(words)) {
      if (/[,;:]/.test(words)) doubts.push(`falta «${open}» en «${sentence.trim()}»`);
      else {
        const lead = words.match(/^[^\p{L}\p{N}]*/u)[0];
        sentence = lead + open.repeat(marks.length) + sentence.slice(lead.length);
        changes.push([marks, `${open.repeat(marks.length)}…${marks}`]);
      }
    }
    out += sentence;
    start = end;
    i = end - 1;
  }
  return { text: out + text.slice(start), changes, doubts };
}

async function basic(text) {
  const res = await fetch(`${config.correctorBase}/v2/check`, { method: 'POST', body: new URLSearchParams({ text, language: 'es' }), signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`LanguageTool respondió ${res.status}`);
  const { matches } = await res.json();
  if (!Array.isArray(matches)) throw new Error('Respuesta rara de LanguageTool');
  const a = applyMatches(text, matches);
  const b = openMarks(a.text);
  return { text: b.text, changes: [...a.changes, ...b.changes], doubts: [...new Set([...a.doubts, ...b.doubts])] };
}

async function correct(raw) {
  const text = String(raw ?? '');
  if (!text.trim()) throw bad('Escribe primero el mensaje');
  if (text.length > 2000) throw bad('El mensaje es demasiado largo');
  if (minute.blocked('all')) throw bad('El corrector se ha usado mucho en el último minuto. Espera un poco.', 429);
  minute.hit('all');
  // Primero las faltas claras (LanguageTool) y después la IA, que ve el sentido. Si una falla, vale la otra.
  let simple = null;
  try { simple = await basic(text); } catch (err) { console.warn('Corrector:', err.message); }
  let note = '';
  if (ai.name()) {
    try { return await ai.correct(text, simple?.text); } catch (err) {
      console.warn('IA:', err.message);
      note = `${ai.name()} no ha podido corregirlo ahora. He usado el corrector sencillo, que solo ve faltas claras.`;
    }
  }
  if (!simple) throw bad(DOWN, 503);
  return { ...simple, by: 'LanguageTool', note };
}

module.exports = { correct, applyMatches, openMarks };
