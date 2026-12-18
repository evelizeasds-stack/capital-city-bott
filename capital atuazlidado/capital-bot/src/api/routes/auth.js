const express = require('express');
const { loadSession, liveAdminLevel, revokeSession } = require('../../auth/session');
const { clearSessionCookie } = require('../../auth/cookies');
const { wrap } = require('../asyncHandler');

const router = express.Router();

// Identidade de quem está logado. Nunca devolve token, hash, expiração interna nem dados de outro usuário.
router.get('/api/me', wrap(async (req, res) => {
  const admin = await loadSession(req, 'admin');
  if (admin) {
    const level = await liveAdminLevel(admin.discord_user_id);
    if (level) {
      return res.json({ ok: true, data: { tipo: 'admin', id: admin.discord_user_id, nome: admin.display_name, nivel: level } });
    }
  }
  const candidate = await loadSession(req, 'candidate');
  if (candidate) {
    return res.json({
      ok: true,
      data: {
        tipo: 'candidato',
        id: candidate.discord_user_id,
        nome: candidate.discord_username,
        vinculado: { discord: true, roblox: Boolean(candidate.roblox_user_id) },
      },
    });
  }
  return res.status(401).json({ ok: false, error: 'Não autenticado.' });
}));

// Encerra as sessões no servidor e limpa os cookies do navegador.
router.post('/api/auth/logout', wrap(async (req, res) => {
  await revokeSession(req, 'admin');
  await revokeSession(req, 'candidate');
  clearSessionCookie(res, 'admin');
  clearSessionCookie(res, 'candidate');
  res.json({ ok: true });
}));

module.exports = router;
