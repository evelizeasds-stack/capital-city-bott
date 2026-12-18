const express = require('express');
const { requireAdmin } = require('../../auth/session');
const admin = require('../../whitelist/admin-service');
const { wrap } = require('../asyncHandler');
const staff = require('../../auth/staff');

const router = express.Router();
const moderator = requireAdmin('moderador');
const superior = requireAdmin('superior');
const body = (req) => req.body || {};

// Todas as rotas exigem sessão de administrador verificada no banco.
// Ações de liberação e revogação de acesso exigem nível "superior".

router.get('/api/admin/dashboard', moderator, wrap(async (req, res) => {
  res.json({ ok: true, data: await admin.dashboard() });
}));

router.get('/api/admin/applications', moderator, wrap(async (req, res) => {
  res.json({ ok: true, data: await admin.listApplications(req.query) });
}));

router.get('/api/admin/applications/:id', moderator, wrap(async (req, res) => {
  res.json({ ok: true, data: await admin.getDetail(req.params.id) });
}));

router.post('/api/admin/applications/:id/approve', moderator, wrap(async (req, res) => {
  res.json({ ok: true, data: await admin.approve(req.params.id, req.admin.id) });
}));

router.post('/api/admin/applications/:id/reject', moderator, wrap(async (req, res) => {
  res.json({ ok: true, data: await admin.reject(req.params.id, req.admin.id, body(req).reason) });
}));

router.post('/api/admin/applications/:id/notes', moderator, wrap(async (req, res) => {
  res.status(201).json({ ok: true, data: await admin.addNote(req.params.id, req.admin.id, body(req).body) });
}));

router.post('/api/admin/applications/:id/interview', moderator, wrap(async (req, res) => {
  const { action, scheduledAt, result } = body(req);
  res.json({ ok: true, data: await admin.interview(req.params.id, req.admin.id, { action, scheduledAt, result }) });
}));

router.post('/api/admin/applications/:id/access/release', superior, wrap(async (req, res) => {
  res.json({ ok: true, data: await admin.releaseAccess(req.params.id, req.admin.id) });
}));

router.post('/api/admin/applications/:id/access/revoke', superior, wrap(async (req, res) => {
  res.json({ ok: true, data: await admin.revokeAccess(req.params.id, req.admin.id, body(req).reason) });
}));

router.get('/api/admin/audit', moderator, wrap(async (req, res) => {
  res.json({ ok: true, data: await admin.listAudit(req.query) });
}));

// Gestão de cargos: somente o proprietário. Superiores e moderadores recebem 403.
const owner = requireAdmin('proprietario');

router.get('/api/admin/staff', owner, wrap(async (req, res) => {
  res.json({ ok: true, data: { items: await staff.listStaff() } });
}));

router.post('/api/admin/staff', owner, wrap(async (req, res) => {
  const { discordUserId, level } = body(req);
  res.status(201).json({ ok: true, data: await staff.grantLevel(req.admin.id, discordUserId, level) });
}));

router.delete('/api/admin/staff/:discordId', owner, wrap(async (req, res) => {
  res.json({ ok: true, data: await staff.revokeLevel(req.admin.id, req.params.discordId) });
}));

module.exports = router;
