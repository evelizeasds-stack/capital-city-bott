const config = require('../../config');

// Proteção contra CSRF nas ações que mudam dados. Com cookies de sessão, a origem precisa ser o site oficial.
// Origem diferente é sempre recusada. Origem ausente só é aceita sem cookies (cliente sem navegador).
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function requireTrustedOrigin(req, res, next) {
  if (!MUTATING.has(req.method)) return next();

  const origin = req.headers.origin;
  if (origin) {
    if (config.api.allowedOrigin && origin === config.api.allowedOrigin) return next();
    return res.status(403).json({ ok: false, error: 'Origem não permitida.' });
  }

  if (req.headers.cookie) {
    return res.status(403).json({ ok: false, error: 'Origem não permitida.' });
  }
  return next();
}

module.exports = { requireTrustedOrigin };
