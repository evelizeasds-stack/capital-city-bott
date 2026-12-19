const config = require('./config');
const db = require('./database');
const { runMigrations } = require('./database/migrate');
const { createDiscordClient, loadCommands, loadEvents } = require('./discord/client');
const { startServer } = require('./api/server');
const notifications = require('./notifications');
const { createLogger } = require('./utils/logger');

const log = createLogger('main');

let client = null;
let server = null;
let shuttingDown = false;

async function start() {
  log.info(`Iniciando bot (ambiente: ${config.env}).`);

  // 1. Banco de dados
  await db.connect();
  await runMigrations();
  const { bootstrapOwner } = require('./auth/staff');
  if (config.discord.ownerDiscordId) {
    const owner = await bootstrapOwner(config.discord.ownerDiscordId);
    log.info(owner.created ? 'Proprietário inicial definido pela configuração.' : 'Proprietário já definido.');
  }

  // 2. Discord
  client = createDiscordClient();
  loadCommands(client);
  loadEvents(client);
  notifications.setClient(client);
  // Envio de notificações por mensagem direta ao candidato. Roda a cada 30 segundos.
  const dispatcher = require('./notifications/dispatcher');
  dispatcher.setSender(async ({ discordUserId, message }) => {
    const user = await client.users.fetch(discordUserId);
    await user.send(message);
  });
  const dispatchTimer = setInterval(() => {
    dispatcher.dispatchPending().catch((err) => log.error('Falha no envio de notificações.', err));
  }, 30000);
  dispatchTimer.unref();
  await client.login(config.discord.token);

  // 3. API Express
  server = await startServer();

  log.info('Serviços iniciados com sucesso.');
}

async function shutdown(signal, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info(`Encerrando (${signal})...`);

  // Força saída se algo travar.
  const force = setTimeout(() => {
    log.error('Encerramento demorou demais. Forçando saída.');
    process.exit(1);
  }, 10000);
  force.unref();

  try {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (client) client.destroy();
    await db.close();
    log.info('Encerrado com segurança.');
  } catch (err) {
    log.error('Erro durante o encerramento.', err);
    exitCode = 1;
  } finally {
    process.exit(exitCode);
  }
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (reason) => {
  log.error('Promise rejeitada sem tratamento.', reason instanceof Error ? reason : new Error(String(reason)));
});
process.on('uncaughtException', (err) => {
  log.error('Exceção não tratada.', err);
  shutdown('uncaughtException', 1);
});

start().catch((err) => {
  log.error('Falha na inicialização.', err);
  shutdown('startup-error', 1);
});
