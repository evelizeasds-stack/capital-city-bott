const fs = require('fs');
const path = require('path');
const { Client, Collection, GatewayIntentBits } = require('discord.js');
const { createLogger } = require('../utils/logger');

const log = createLogger('discord');

const COMMANDS_DIR = path.join(__dirname, 'commands');
const EVENTS_DIR = path.join(__dirname, 'events');

function createDiscordClient() {
  // Apenas intents não privilegiados. GuildMembers é privilegiado e exigiria
  // ativação no Developer Portal; os dados de cargo chegam em interaction.member.
  const client = new Client({
    intents: [GatewayIntentBits.Guilds],
  });

  client.commands = new Collection();
  return client;
}

// Lista os arquivos .js de uma pasta. Pasta ausente gera aviso, não erro fatal.
function listModuleFiles(dir) {
  if (!fs.existsSync(dir)) {
    log.warn(`Pasta não encontrada: ${path.basename(dir)}`);
    return [];
  }
  return fs
    .readdirSync(dir)
    .filter((file) => file.endsWith('.js'))
    .map((file) => path.join(dir, file));
}

// Carrega um arquivo isoladamente: um erro aqui não impede os demais.
function requireSafely(file) {
  try {
    return { loaded: require(file) };
  } catch (err) {
    return { error: err.message };
  }
}

function isValidCommand(command) {
  return Boolean(
    command &&
      command.data &&
      typeof command.data.name === 'string' &&
      typeof command.data.toJSON === 'function' &&
      typeof command.execute === 'function'
  );
}

function isValidEvent(event) {
  return Boolean(
    event &&
      typeof event.name === 'string' &&
      event.name.length > 0 &&
      typeof event.execute === 'function' &&
      (event.once === undefined || typeof event.once === 'boolean')
  );
}

function loadCommands(client) {
  let count = 0;

  for (const file of listModuleFiles(COMMANDS_DIR)) {
    const fileName = path.basename(file);
    const { loaded: command, error } = requireSafely(file);

    if (error) {
      log.error(`Falha ao carregar ${fileName}: ${error}`);
      continue;
    }

    if (!isValidCommand(command)) {
      log.error(`Comando ignorado (estrutura inválida): ${fileName}. Esperado: data e execute().`);
      continue;
    }

    // Duplicado é erro de configuração: interrompe a inicialização.
    if (client.commands.has(command.data.name)) {
      throw new Error(`Comando duplicado: /${command.data.name} (arquivo ${fileName})`);
    }

    client.commands.set(command.data.name, command);
    count += 1;
    log.info(`Comando carregado: /${command.data.name}`);
  }

  return count;
}

function loadEvents(client) {
  let count = 0;

  for (const file of listModuleFiles(EVENTS_DIR)) {
    const fileName = path.basename(file);
    const { loaded: event, error } = requireSafely(file);

    if (error) {
      log.error(`Falha ao carregar evento ${fileName}: ${error}`);
      continue;
    }

    if (!isValidEvent(event)) {
      log.error(`Evento ignorado (estrutura inválida): ${fileName}. Esperado: name e execute().`);
      continue;
    }

    const handler = (...args) =>
      Promise.resolve(event.execute(...args)).catch((err) =>
        log.error(`Erro no evento ${event.name}`, err)
      );

    if (event.once) client.once(event.name, handler);
    else client.on(event.name, handler);

    count += 1;
    log.info(`Evento carregado: ${event.name}`);
  }

  return count;
}

module.exports = { createDiscordClient, loadCommands, loadEvents };
