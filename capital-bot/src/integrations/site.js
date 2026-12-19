// Integração com o site da Whitelist.
// Nesta etapa, apenas a estrutura. A comunicação real (envio e recebimento
// de solicitações) será implementada na próxima etapa.
//
// Autenticação prevista: o site envia Authorization: Bearer <BOT_API_TOKEN>
// para as rotas do bot, e o bot envia o mesmo token ao site ao chamá-lo.

const { createLogger } = require('../utils/logger');
const log = createLogger('site');

async function notifySiteStatus() {
  log.debug('Integração com o site ainda não implementada.');
  return false;
}

module.exports = { notifySiteStatus };
