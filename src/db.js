const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');

if (config.dbPath !== ':memory:') fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
const db = new DatabaseSync(config.dbPath);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL DEFAULT '',
  is_admin INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  sms_campus TEXT NOT NULL DEFAULT '',         -- vacío = todas las ciudades
  sms_daily INTEGER NOT NULL DEFAULT 5000,     -- tope de SMS al día
  session_version INTEGER NOT NULL DEFAULT 1,  -- sube al cambiar la contraseña o desactivar: cierra sus sesiones
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- Envíos. No guarda los números, solo cuántos.
CREATE TABLE IF NOT EXISTS sms_sends (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  user_name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('real','test','simulated')),
  list_name TEXT NOT NULL DEFAULT '',
  campus TEXT NOT NULL DEFAULT '',
  people INTEGER NOT NULL,
  parts INTEGER NOT NULL,
  text TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('sending','accepted','error','unknown')),
  ref TEXT NOT NULL DEFAULT '',
  response TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS sms_sends_user ON sms_sends(user_id, created_at);

-- SMS recibidos. Los ignorados se borran; los demás quedan como registro de la baja.
CREATE TABLE IF NOT EXISTS replies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT NOT NULL,
  message TEXT NOT NULL,
  dedupe TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','sms_off','inactive')),
  people TEXT NOT NULL DEFAULT '',
  handled_by TEXT NOT NULL DEFAULT '',
  handled_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`);

// Sin SESSION_SECRET se crea uno al azar y se guarda con los datos: las sesiones siguen abiertas tras cada despliegue
if (config.sessionSecret.length < 32) {
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('session_secret', ?)").run(crypto.randomBytes(32).toString('hex'));
  config.sessionSecret = db.prepare("SELECT value FROM settings WHERE key = 'session_secret'").get().value;
}

module.exports = { db };
