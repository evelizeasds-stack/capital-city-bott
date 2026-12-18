const express = require('express');
const { getPool } = require('../../database');
const { createLogger } = require('../../utils/logger');
const whitelistRoutes = require('./whitelist');
const adminRoutes = require('./admin');
const candidateRoutes = require('./candidate');
const authRoutes = require('./auth');
const oauthRoutes = require('./oauth');

const log = createLogger('api');
const router = express.Router();

// Pública: usada pelo Railway para verificar se o serviço está vivo.
// Não expõe versão, configuração nem detalhes internos.
router.get('/health', async (req, res) => {
  let database = 'ok';
  try {
    await getPool().query('SELECT 1');
  } catch (err) {
    database = 'indisponivel';
    log.warn('Health check: banco indisponível.');
  }

  const healthy = database === 'ok';
  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'ok' : 'degradado',
    database,
    uptime: Math.round(process.uptime()),
  });
});

router.use(whitelistRoutes);
router.use(adminRoutes);
router.use(candidateRoutes);
router.use(authRoutes);
router.use(oauthRoutes);

module.exports = router;
