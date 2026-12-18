const crypto = require('crypto');
const { query } = require('../database');

// Limite de requisições guardado no PostgreSQL: vale para todas as instâncias do bot.
// Janela fixa. O bucket é o nome da ação mais um identificador já anonimizado.
async function consumeRateLimit(action, identifier, max, windowMs) {
  const now = Date.now();
  const windowStart = new Date(Math.floor(now / windowMs) * windowMs);
  const bucket = `${action}:${identifier}`;

  const { rows } = await query(
    `INSERT INTO rate_limit_hits (bucket, window_start, hits)
     VALUES ($1, $2, 1)
     ON CONFLICT (bucket, window_start) DO UPDATE SET hits = rate_limit_hits.hits + 1
     RETURNING hits`,
    [bucket, windowStart]
  );

  // Limpeza ocasional de janelas antigas (evita crescimento infinito da tabela).
  if (Math.random() < 0.01) {
    await query(`DELETE FROM rate_limit_hits WHERE window_start < NOW() - INTERVAL '1 day'`);
  }

  return {
    allowed: rows[0].hits <= max,
    retryAfterSec: Math.max(1, Math.ceil((windowStart.getTime() + windowMs - now) / 1000)),
  };
}

// Anonimiza o IP antes de guardar: o banco nunca recebe o endereço real.
function ipBucket(ip) {
  return crypto.createHash('sha256').update(String(ip || 'desconhecido')).digest('hex').slice(0, 32);
}

module.exports = { consumeRateLimit, ipBucket };
