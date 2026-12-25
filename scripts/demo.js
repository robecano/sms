#!/usr/bin/env node
/** Demo sin tocar nada real: Planning Center y LabsMobile simulados. admin@demo.es / demo · sara@demo.es / demodemo (solo Barcelona) */
const os = require('os');
const fs = require('fs');
const path = require('path');

Object.assign(process.env, {
  NODE_ENV: 'test', DB_PATH: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sms-demo-')), 'demo.db'), SESSION_SECRET: 'demo-'.repeat(10),
  ADMIN_EMAIL: 'admin@demo.es', ADMIN_PASSWORD: 'demo', PCO_APP_ID: 'demo', PCO_SECRET: 'demo', LABS_USER: 'demo', LABS_TOKEN: 'demo',
});
const config = require('../src/config');
const { createFakePco } = require('../test/fake-pco');
const { createFakeLabs } = require('../test/fake-labs');
const { createFakeCorrector } = require('../test/fake-corrector');

(async () => {
  config.pco.base = await createFakePco().listen();
  config.labs.base = await createFakeLabs().listen();
  config.correctorBase = await createFakeCorrector().listen();
  const { app } = require('../server');
  require('../src/db').db.prepare("INSERT INTO users (email, name, password_hash, sms_campus) VALUES ('sara@demo.es', 'Sara Gil', ?, 'Barcelona')").run(require('../src/auth').hashPassword('demodemo'));
  require('../src/sms').startScheduler();
  const port = Number(process.env.PORT) || 3000;
  app.listen(port, () => console.log(`Demo en http://localhost:${port}`));
})();
