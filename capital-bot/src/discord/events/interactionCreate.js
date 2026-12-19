const { Events, MessageFlags } = require('discord.js');
const { createLogger } = require('../../utils/logger');

const log = createLogger('interaction');

// Resumo seguro de um erro: código e mensagem, sem objeto completo.
function summarize(err) {
  return [err && err.code, err && err.message].filter(Boolean).join(' - ');
}

// Envia uma mensagem de erro ephemeral. Se o envio também falhar, registra o motivo
// em vez de ignorar silenciosamente.
async function sendErrorReply(interaction, content) {
  const payload = { content, flags: MessageFlags.Ephemeral };
  const useFollowUp = interaction.replied || interaction.deferred;
  const method = useFollowUp ? 'followUp' : 'reply';

  try {
    if (useFollowUp) await interaction.followUp(payload);
    else await interaction.reply(payload);
  } catch (err) {
    log.error(`Falha ao enviar resposta de erro (${method}) para /${interaction.commandName}: ${summarize(err)}`);
  }
}

module.exports = {
  name: Events.InteractionCreate,
  once: false,
  async execute(interaction) {
    if (!interaction.isChatInputCommand()) return;

    const command = interaction.client.commands.get(interaction.commandName);
    if (!command) {
      log.warn(`Comando desconhecido recebido: /${interaction.commandName}`);
      await sendErrorReply(interaction, 'Este comando não está disponível.');
      return;
    }

    try {
      await command.execute(interaction);
    } catch (err) {
      log.error(`Falha ao executar /${interaction.commandName}: ${summarize(err)}`, err);
      await sendErrorReply(interaction, 'Ocorreu um erro ao executar este comando.');
    }
  },
};
