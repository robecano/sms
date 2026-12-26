const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const envFile = path.join(root, '.env');
if (fs.existsSync(envFile) && process.env.NODE_ENV !== 'test') process.loadEnvFile(envFile);

const url = (raw, fallback) => (raw || fallback).replace(/\/$/, '');

module.exports = {
  root,
  port: Number(process.env.PORT) || 3000,
  production: process.env.NODE_ENV === 'production',
  tz: process.env.APP_TZ || 'Europe/Madrid',
  sessionSecret: process.env.SESSION_SECRET || '',
  dbPath: process.env.DB_PATH === ':memory:' ? ':memory:' : path.resolve(root, process.env.DB_PATH || 'data/app.db'),
  adminEmail: (process.env.ADMIN_EMAIL || '').trim().toLowerCase(),
  adminPassword: process.env.ADMIN_PASSWORD || '',

  pco: {
    base: url(process.env.PCO_BASE_URL, 'https://api.planningcenteronline.com'),
    appId: process.env.PCO_APP_ID || '',
    secret: process.env.PCO_SECRET || '',
  },
  labs: {
    base: url(process.env.LABS_BASE_URL, 'https://api.labsmobile.com'),
    user: process.env.LABS_USER || '',
    token: process.env.LABS_TOKEN || '',
  },
  publicUrl: url(process.env.PUBLIC_URL, 'https://sms.iglesiahillsong.com'), // adonde avisa LabsMobile de las entregas
  quiet: [22, 8], // de 22:00 a 8:00 los envíos piden una segunda confirmación
  // Avisos por email (opcional)
  smtp: { host: process.env.SMTP_HOST || '', port: Number(process.env.SMTP_PORT) || 465, user: process.env.SMTP_USER || '', pass: process.env.SMTP_PASS || '', from: process.env.SMTP_FROM || '' },
  // Corrección con IA (opcional): una clave de Groq, Claude o Mistral
  ai: { key: (process.env.AI_KEY || '').trim(), model: process.env.AI_MODEL || '', claudeBase: 'https://api.anthropic.com', groqBase: 'https://api.groq.com', mistralBase: 'https://api.mistral.ai' },
  correctorBase: url(process.env.CORRECTOR_BASE_URL, 'https://api.languagetool.org'),
  smsSender: (process.env.SMS_SENDER || '').trim(), // vacío = el remitente por defecto de la cuenta
  smsConsentField: String(process.env.SMS_CONSENT_FIELD || '924396'), // campo Sí/No de PCO: Privacidad → SMS Marketing
};
