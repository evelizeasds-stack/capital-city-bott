const express = require('express');
const { requireCandidate } = require('../../auth/session');
const admin = require('../../whitelist/admin-service');
const { cancelByCandidate } = require('../../whitelist/candidate-service');
const { DomainError } = require('../../whitelist/errors');
const { wrap } = require('../asyncHandler');

const router = express.Router();

// Painel do candidato: só as próprias candidaturas. Observações internas nunca aparecem aqui.
router.get('/api/candidate/applications', requireCandidate(), wrap(async (req, res) => {
  res.json({ ok: true, applications: await admin.listForCandidate(req.candidate.discordUserId) });
}));

// Cancelamento pelo próprio candidato, enquanto a candidatura estiver em análise.
router.post('/api/candidate/applications/:protocol/cancel', requireCandidate(), wrap(async (req, res) => {
  try {
    const data = await cancelByCandidate(req.params.protocol, req.candidate.discordUserId);
    res.json({ ok: true, data });
  } catch (err) {
    if (err instanceof DomainError) return res.status(err.status).json({ ok: false, error: err.message });
    throw err;
  }
}));

module.exports = router;
