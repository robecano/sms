// Copia de seguridad de la base de datos: una cada noche en el volumen (14 días) y otra al momento para descargar.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');
const { db } = require('./db');

const KEEP = 14;
const dir = () => path.join(config.dbPath === ':memory:' ? os.tmpdir() : path.dirname(config.dbPath), 'backups');
const NAME = /^sms-\d{4}-\d{2}-\d{2}\.db$/;
const day = () => new Intl.DateTimeFormat('en-CA', { timeZone: config.tz }).format(new Date());

/** Copia completa y comprobada. Solo se da por buena si SQLite la lee sin fallos. */
function copyTo(file, forDownload) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.rmSync(tmp, { force: true });
  try {
    db.prepare('VACUUM INTO ?').run(tmp);
    fs.chmodSync(tmp, 0o600);
    const copy = new DatabaseSync(tmp);
    try {
      // La clave de las sesiones no sale del servidor: al restaurar se crea otra
      if (forDownload) copy.exec("PRAGMA secure_delete = ON; DELETE FROM settings WHERE key = 'session_secret'; VACUUM;");
      if (copy.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('La copia no se lee bien');
    } finally { copy.close(); }
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

const list = () => { try { return fs.readdirSync(dir()).filter((f) => NAME.test(f)).sort(); } catch { return []; } };
const last = () => list().at(-1)?.slice(4, 14) || null;

function nightly() {
  const file = path.join(dir(), `sms-${day()}.db`);
  if (fs.existsSync(file)) return;
  fs.mkdirSync(dir(), { recursive: true });
  copyTo(file);
  for (const old of list().slice(0, -KEEP)) fs.rmSync(path.join(dir(), old), { force: true });
}

/** Archivo temporal con la copia de ahora mismo; lo borra quien lo envía */
function forDownload() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'copia-')), 'sms.db');
  copyTo(file, true);
  return { file, name: `sms-copia-${day()}.db`, done: () => fs.rmSync(path.dirname(file), { recursive: true, force: true }) };
}

function start() {
  const run = () => { try { nightly(); } catch (err) { console.error('Copia de seguridad:', err.message); } };
  setTimeout(run, 60000).unref();
  setInterval(run, 60 * 60000).unref(); // la primera hora de cada día
}

module.exports = { nightly, forDownload, last, list, dir, start };
