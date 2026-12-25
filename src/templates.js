// Mensajes guardados: los ven y usan todos; los cambia o borra quien los creó o un administrador.
const { db } = require('./db');
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

const list = (user) => db.prepare('SELECT id, name, text, user_id FROM templates ORDER BY name COLLATE NOCASE').all().map(({ user_id, ...t }) => ({ ...t, mine: !!user.is_admin || user_id === user.id }));

function save(user, body) {
  const name = String(body?.name || '').trim().replace(/\s+/g, ' ');
  const text = String(body?.text || '').trim();
  if (!name || name.length > 60) throw bad('Ponle un nombre de hasta 60 letras');
  if (!text || text.length > 2000) throw bad('Escribe primero el mensaje');
  const old = db.prepare('SELECT * FROM templates WHERE name = ? COLLATE NOCASE').get(name);
  if (!old) {
    if (db.prepare('SELECT COUNT(*) AS n FROM templates').get().n >= 200) throw bad('Hay demasiados mensajes guardados. Borra alguno.');
    return { id: Number(db.prepare('INSERT INTO templates (name, text, user_id) VALUES (?, ?, ?)').run(name, text, user.id).lastInsertRowid) };
  }
  if (!user.is_admin && old.user_id !== user.id) throw bad('Ya hay un mensaje con ese nombre, de otra persona. Usa otro nombre.', 409);
  if (body.replace !== true) throw Object.assign(bad('Ya hay un mensaje con ese nombre', 409), { ask: 'replace' });
  db.prepare('UPDATE templates SET text = ? WHERE id = ?').run(text, old.id);
  return { id: old.id };
}

function remove(user, id) {
  const [where, args] = user.is_admin ? ['', []] : [' AND user_id = ?', [user.id]];
  if (!db.prepare(`DELETE FROM templates WHERE id = ?${where}`).run(Number(id), ...args).changes) throw bad('No se puede borrar: ya no existe o es de otra persona', 404);
  return { ok: true };
}

module.exports = { list, save, remove };
