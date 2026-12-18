const { SlashCommandBuilder, MessageFlags } = require('discord.js');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('ping')
    .setDescription('Verifica se o bot da Whitelist está online.'),

  async execute(interaction) {
    // Momento em que o bot começou a tratar a interação.
    const receivedAt = Date.now();

    // Latência do gateway (WebSocket) informada pelo discord.js.
    // Pode ser -1 logo após a conexão, quando ainda não há heartbeat medido.
    const gatewayPing = interaction.client.ws.ping;
    const gatewayText = gatewayPing >= 0 ? `${Math.round(gatewayPing)}ms` : 'indisponível';

    // Tempo de resposta da API: da recepção até a confirmação da resposta inicial.
    await interaction.reply({
      content: 'Medindo...',
      flags: MessageFlags.Ephemeral,
    });
    const apiResponseMs = Date.now() - receivedAt;

    // Atualiza a mesma resposta efêmera com os valores medidos.
    await interaction.editReply({
      content: [
        'Online.',
        `Latência do gateway: ${gatewayText}`,
        `Tempo de resposta da API: ${apiResponseMs}ms`,
      ].join('\n'),
    });
  },
};
