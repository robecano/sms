// Plantillas: las ven y usan todos; las cambia o borra quien las creó o un administrador.
const { db } = require('./db');
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

// Las de partida se crean una sola vez; después son como las demás (del administrador)
if (!db.prepare("SELECT 1 FROM settings WHERE key = 'templates_seeded'").get()) {
  for (const [name, text] of [
    ['Recordatorio del domingo', 'Hola {nombre}, te esperamos este domingo a las [hora] en [lugar]. ¡Nos vemos!'],
    ['Invitación a un evento', 'Hola {nombre}, el [día] a las [hora] tenemos [evento] en [lugar]. Más info: [enlace]'],
    ['Cambio de hora o lugar', 'Hola {nombre}, cambio importante: [evento] será el [día] a las [hora] en [lugar].'],
    ['Aviso al equipo', 'Hola {nombre}, recuerda que este domingo sirves en [equipo]. Te esperamos a las [hora]. ¡Gracias!'],
    ['Bienvenida', 'Hola {nombre}, gracias por venir a Hillsong. Nos encantaría volver a verte: [día] a las [hora] en [lugar].'],
  ]) db.prepare('INSERT OR IGNORE INTO templates (name, text) VALUES (?, ?)').run(name, text);
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('templates_seeded', '1')").run();
}

const list = (user) => db.prepare('SELECT id, name, text, user_id FROM templates ORDER BY name COLLATE NOCASE').all().map(({ user_id, ...t }) => ({ ...t, mine: !!user.is_admin || user_id === user.id }));

function read(body) {
  const name = String(body?.name || '').trim().replace(/\s+/g, ' ');
  const text = String(body?.text || '').trim();
  if (!name || name.length > 60) throw bad('Ponle un nombre de hasta 60 letras');
  if (!text || text.length > 2000) throw bad('Escribe el mensaje');
  return { name, text, same: db.prepare('SELECT * FROM templates WHERE name = ? COLLATE NOCASE').get(name) };
}

function save(user, body) {
  const { name, text, same } = read(body);
  if (!same) {
    if (db.prepare('SELECT COUNT(*) AS n FROM templates').get().n >= 200) throw bad('Hay demasiadas plantillas. Borra alguna.');
    db.prepare('INSERT INTO templates (name, text, user_id) VALUES (?, ?, ?)').run(name, text, user.id);
    return;
  }
  if (!user.is_admin && same.user_id !== user.id) throw bad('Ya hay una plantilla con ese nombre, de otra persona. Usa otro nombre.', 409);
  if (body.replace !== true) throw Object.assign(bad('Ya hay una plantilla con ese nombre', 409), { ask: 'replace' });
  db.prepare('UPDATE templates SET text = ? WHERE id = ?').run(text, same.id);
}

function edit(user, id, body) {
  const old = db.prepare('SELECT * FROM templates WHERE id = ?').get(Number(id));
  if (!old || (!user.is_admin && old.user_id !== user.id)) throw bad('No se puede editar: ya no existe o es de otra persona', 404);
  const { name, text, same } = read(body);
  if (same && same.id !== old.id) throw bad('Ya hay una plantilla con ese nombre', 409);
  db.prepare('UPDATE templates SET name = ?, text = ? WHERE id = ?').run(name, text, old.id);
}

function remove(user, id) {
  const [where, args] = user.is_admin ? ['', []] : [' AND user_id = ?', [user.id]];
  if (!db.prepare(`DELETE FROM templates WHERE id = ?${where}`).run(Number(id), ...args).changes) throw bad('No se puede borrar: ya no existe o es de otra persona', 404);
  return { ok: true };
}

module.exports = { list, save, edit, remove };
