const config = require('../config');
const { createLogger } = require('../utils/logger');

const log = createLogger('notify');
let discordClient = null;

// Recebe o client após o login para poder enviar mensagens.
function setClient(client) {
  discordClient = client;
}

// Envia uma mensagem simples ao canal de log configurado, se existir.
async function notifyStaff(message) {
  if (!discordClient || !config.discord.logChannelId) return false;
  try {
    const channel = await discordClient.channels.fetch(config.discord.logChannelId);
    if (!channel || !channel.isTextBased()) return false;
    await channel.send({ content: message, allowedMentions: { parse: [] } });
    return true;
  } catch (err) {
    log.error('Falha ao enviar notificação ao canal de log.', err);
    return false;
  }
}

module.exports = { setClient, notifyStaff };
