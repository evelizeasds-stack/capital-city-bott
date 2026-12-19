const crypto = require('crypto');
const express = require('express');
const config = require('../../config');
const { validateApplication } = require('../../whitelist/validate');
const { submitApplication } = require('../../whitelist/submit');
const { DomainError } = require('../../whitelist/errors');
const { consumeRateLimit, ipBucket } = require('../../whitelist/ratelimit');
const { loadSession } = require('../../auth/session');
const { wrap } = require('../asyncHandler');
const { createLogger } = require('../../utils/logger');

const log = createLogger('whitelist');
const router = express.Router();

// Chave de idempotência enviada pelo site: 16 a 64 caracteres seguros.
function parseIdempotencyKey(raw) {
  if (typeof raw !== 'string') return null;
  return /^[A-Za-z0-9_-]{16,64}$/.test(raw) ? raw : null;
}

function hashRequest(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

// Envio exige conta Roblox e Discord vinculadas por OAuth (sessão de candidato).
// Os IDs nunca são aceitos só porque vieram no corpo da requisição.
router.post(
  '/api/whitelist/applications',
  wrap(async (req, res) => {
    if (!req.is('application/json')) {
      return res.status(415).json({ ok: false, error: 'Envie os dados em formato JSON.' });
    }

    const limit = await consumeRateLimit('submit', ipBucket(req.ip), config.whitelist.rateLimitMax, config.whitelist.rateLimitWindowMs);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      return res.status(429).json({ ok: false, error: 'Muitas tentativas de envio. Aguarde alguns minutos e tente de novo.' });
    }

    const candidate = await loadSession(req, 'candidate');
    if (!candidate) {
      return res.status(401).json({ ok: false, error: 'Entre com sua conta Roblox e Discord para enviar a candidatura.' });
    }
    if (!candidate.roblox_user_id || !candidate.discord_user_id || !candidate.discord_username) {
      return res.status(403).json({ ok: false, error: 'Vincule sua conta Roblox e Discord para continuar.' });
    }

    const idempotencyKey = parseIdempotencyKey(req.get('Idempotency-Key'));
    if (!idempotencyKey) {
      return res.status(400).json({ ok: false, error: 'Cabeçalho Idempotency-Key ausente ou inválido.' });
    }

    const result = validateApplication(req.body);
    if (!result.ok) {
      return res.status(400).json({ ok: false, error: 'Revise os campos da candidatura.', fields: result.errors });
    }
    const value = result.value;

    if (value.roblox_id !== candidate.roblox_user_id) {
      return res.status(403).json({ ok: false, error: 'A conta Roblox vinculada não confere com os dados enviados.' });
    }
    if (value.discord_username.toLowerCase() !== String(candidate.discord_username).toLowerCase()) {
      return res.status(403).json({ ok: false, error: 'A conta Discord vinculada não confere com os dados enviados.' });
    }

    try {
      const out = await submitApplication({
        value,
        discordUserId: candidate.discord_user_id,
        idempotencyKey,
        requestHash: hashRequest(value),
      });
      if (!out.replayed) log.info(`Candidatura registrada: ${out.protocol}`);
      return res.status(out.replayed ? 200 : 201).json({ ok: true, protocol: out.protocol, replayed: out.replayed });
    } catch (err) {
      if (err instanceof DomainError) {
        return res.status(err.status).json({ ok: false, error: err.message });
      }
      throw err;
    }
  })
);

module.exports = router;
