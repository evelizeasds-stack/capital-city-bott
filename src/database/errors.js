// Erros que indicam banco fora do ar (não erro de dados). Quem chama responde 503.
const DB_UNAVAILABLE_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', '57P01', '57P02', '57P03', '53300']);

function isDatabaseUnavailable(err) {
  if (!err) return false;
  if (DB_UNAVAILABLE_CODES.has(err.code)) return true;
  if (typeof err.code === 'string' && err.code.startsWith('08')) return true;
  return /encerrado|Connection terminated/i.test(err.message || '');
}

module.exports = { isDatabaseUnavailable };
