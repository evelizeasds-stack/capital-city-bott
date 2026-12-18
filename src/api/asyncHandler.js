const { DomainError } = require('../whitelist/errors');

// Envolve rotas assíncronas: erros de regra viram resposta com status; o resto segue para o handler global.
function wrap(fn) {
  return (req, res, next) =>
    Promise.resolve(fn(req, res, next)).catch((err) => {
      if (err instanceof DomainError) {
        return res.status(err.status).json({ ok: false, error: err.message });
      }
      return next(err);
    });
}

module.exports = { wrap };
