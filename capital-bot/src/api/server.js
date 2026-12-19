const express = require('express');
const config = require('../config');
const routes = require('./routes');
const { requireTrustedOrigin } = require('./middleware/origin');
const { createLogger } = require('../utils/logger');
const { isDatabaseUnavailable } = require('../database/errors');

const log = createLogger('api');

function createApp() {
  const app = express();

  app.disable('x-powered-by');
  // Atrás do proxy do Railway, o IP real do cliente vem em X-Forwarded-For.
  app.set('trust proxy', config.api.trustProxy);

  // CORS: só o site oficial recebe cabeçalhos de origem, e só ele pode enviar credenciais (cookies).
  // Nunca usamos curinga (*) junto com credenciais.
  app.use((req, res, next) => {
    res.setHeader('Vary', 'Origin');
    const origin = req.headers.origin;
    if (origin && config.api.allowedOrigin && origin === config.api.allowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Idempotency-Key');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    return next();
  });

  app.use(express.json({ limit: '50kb' }));
  app.use(requireTrustedOrigin);

  app.use('/', routes);

  app.use((req, res) => {
    res.status(404).json({ ok: false, error: 'Rota não encontrada.' });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ ok: false, error: 'JSON inválido.' });
    }
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ ok: false, error: 'Os dados enviados são grandes demais.' });
    }
    if (isDatabaseUnavailable(err)) {
      log.error(`Banco indisponível na rota ${req.method} ${req.path}: ${err.message}`);
      return res.status(503).json({ ok: false, error: 'Serviço temporariamente indisponível. Tente novamente em instantes.' });
    }
    log.error(`Erro na rota ${req.method} ${req.path}`, err);
    return res.status(500).json({ ok: false, error: 'Erro interno.' });
  });

  return app;
}

function startServer() {
  const app = createApp();
  return new Promise((resolve) => {
    const server = app.listen(config.port, '0.0.0.0', () => {
      log.info(`API ouvindo na porta ${config.port}.`);
      resolve(server);
    });
  });
}

module.exports = { createApp, startServer };
