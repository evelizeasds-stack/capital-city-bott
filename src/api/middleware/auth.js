const crypto = require('crypto');
const config = require('../../config');

// Compara tokens em tempo constante para evitar ataques por tempo de resposta.
function safeEqual(a, b) {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// Exige o header: Authorization: Bearer <BOT_API_TOKEN>
function requireBotToken(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';

  if (!token || !safeEqual(token, config.api.botToken)) {
    return res.status(401).json({ ok: false, error: 'Não autorizado.' });
  }
  return next();
}

module.exports = { requireBotToken };
