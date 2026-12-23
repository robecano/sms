const express = require('express');
const auth = require('./auth');
const replies = require('./replies');

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

/** /api/replies: respuestas a los SMS (solo administradores: se ven datos de personas) */
module.exports = function replyRoutes() {
  const r = express.Router();
  r.use(auth.requireAdmin);
  r.get('/', (_req, res) => res.json(replies.list()));
  r.get('/:id/people', wrap(async (req, res) => res.json(await replies.peopleOf(req.params.id))));
  r.post('/:id/sms-off', wrap(async (req, res) => res.json(await replies.smsOff(req.params.id, req.user))));
  r.post('/:id/inactivate', wrap(async (req, res) => res.json(await replies.inactivate(req.params.id, req.body?.person, req.user))));
  r.delete('/:id', (req, res) => (replies.ignore(req.params.id), res.json({ ok: true })));
  return r;
};
