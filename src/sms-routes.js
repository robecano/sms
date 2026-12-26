const express = require('express');
const auth = require('./auth');
const sms = require('./sms');
const { correct } = require('./correct');
const templates = require('./templates');
const ai = require('./ai');
const alerts = require('./alerts');
const backup = require('./backup');

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

/** /api/sms: calcular y enviar */
module.exports = function smsRoutes() {
  const r = express.Router();
  r.use(auth.requireAuth);
  r.use((_req, res, next) => (res.setHeader('Cache-Control', 'no-store'), next()));

  r.get('/', wrap(async (req, res) => {
    const out = await sms.overview(req.user);
    res.json({ ...out, templates: templates.list(req.user), ai: ai.name(), ...(req.user.is_admin ? { notices: alerts.notices(out.credits, out.rate), alerts: alerts.state(), backup: backup.last() } : {}) });
  }));
  r.post('/templates', (req, res) => (templates.save(req.user, req.body), res.json(templates.list(req.user))));
  r.get('/templates', (req, res) => res.json(templates.list(req.user)));
  r.put('/templates/:id', (req, res) => (templates.edit(req.user, req.params.id, req.body), res.json(templates.list(req.user))));
  r.delete('/templates/:id', (req, res) => (templates.remove(req.user, req.params.id), res.json(templates.list(req.user))));
  r.put('/alerts', auth.requireAdmin, wrap(async (req, res) => res.json(await alerts.setEmail(req.body?.email))));
  r.get('/history/:id/failed', (req, res) => res.json(sms.failedPhones(req.user, req.params.id)));
  r.get('/history', (req, res) => res.json(sms.history(req.user)));
  r.delete('/history/:id', (req, res) => res.json(sms.removeSend(req.user, req.params.id)));
  r.get('/scheduled', wrap(async (req, res) => res.json(await sms.scheduled(req.user))));
  r.delete('/scheduled/:id', (req, res) => res.json(sms.removeScheduled(req.user, req.params.id)));
  r.post('/calc/:id/schedule', (req, res) => res.json(sms.schedule(req.user, req.params.id, req.body)));
  r.put('/price', auth.requireAdmin, (req, res) => (sms.setPrice(req.body?.eur), res.json({ price: sms.price() })));
  r.post('/correct', wrap(async (req, res) => res.json(await correct(req.body?.text))));
  r.post('/calc', wrap(async (req, res) => res.json(await sms.startCalc(req.user, req.body))));
  r.get('/calc/:id', wrap(async (req, res) => res.json(await sms.calcStatus(req.user, req.params.id))));
  r.post('/calc/:id/send', wrap(async (req, res) => res.json(await sms.send(req.user, req.params.id, req.body?.confirm, req.body?.night))));
  r.post('/test', wrap(async (req, res) => res.json(await sms.sendTest(req.user, req.body))));
  r.post('/test/schedule', (req, res) => res.json(sms.scheduleTest(req.user, req.body)));
  r.put('/mode', auth.requireAdmin, (req, res) => (sms.setReal(req.body?.real === true), res.json({ real: sms.isReal() })));

  return r;
};
