const { Events } = require('discord.js');
const { createLogger } = require('../../utils/logger');

const log = createLogger('ready');

module.exports = {
  name: Events.ClientReady,
  once: true,
  execute(client) {
    log.info(`Bot online como ${client.user.tag} (${client.guilds.cache.size} servidor(es)).`);
  },
};
