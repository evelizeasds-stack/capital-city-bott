// Uso: npm run register
// Registra os comandos slash. Com DISCORD_GUILD_ID, o registro é imediato no servidor;
// sem ele, é global e pode demorar até 1 hora para aparecer.
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { REST, Routes } = require('discord.js');

function fail(message) {
  console.error(`[register] ${message}`);
  process.exit(1);
}

// Nunca imprime valores de variáveis, apenas os nomes das que faltam.
const missing = ['DISCORD_TOKEN', 'DISCORD_CLIENT_ID'].filter(
  (key) => !process.env[key] || !process.env[key].trim()
);
if (missing.length) {
  fail(`Variáveis ausentes: ${missing.join(', ')}`);
}

const COMMANDS_DIR = path.join(__dirname, 'commands');
if (!fs.existsSync(COMMANDS_DIR)) {
  fail('Pasta de comandos não encontrada. Registro cancelado.');
}

const commands = [];
const names = new Set();

for (const file of fs.readdirSync(COMMANDS_DIR).filter((f) => f.endsWith('.js'))) {
  let command;
  try {
    command = require(path.join(COMMANDS_DIR, file));
  } catch (err) {
    fail(`Falha ao carregar ${file}: ${err.message}`);
  }

  if (
    !command ||
    !command.data ||
    typeof command.data.toJSON !== 'function' ||
    typeof command.execute !== 'function'
  ) {
    fail(`Estrutura inválida em ${file}. Esperado: data e execute().`);
  }

  let json;
  try {
    json = command.data.toJSON();
  } catch (err) {
    fail(`Não foi possível gerar a definição de ${file}: ${err.message}`);
  }

  if (!json || typeof json.name !== 'string' || json.name.length === 0) {
    fail(`Nome de comando inválido em ${file}.`);
  }

  if (names.has(json.name)) {
    fail(`Comando duplicado: /${json.name} (arquivo ${file})`);
  }

  names.add(json.name);
  commands.push(json);
}

// Sem comandos válidos, o PUT removeria todos os comandos existentes. Isso é recusado.
if (commands.length === 0) {
  fail('Nenhum comando válido encontrado. Registro cancelado para não remover comandos existentes.');
}

const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);

(async () => {
  const guildId = process.env.DISCORD_GUILD_ID;
  const route = guildId
    ? Routes.applicationGuildCommands(process.env.DISCORD_CLIENT_ID, guildId)
    : Routes.applicationCommands(process.env.DISCORD_CLIENT_ID);

  console.log(`[register] Registrando ${commands.length} comando(s) ${guildId ? 'no servidor' : 'globalmente'}...`);

  try {
    const data = await rest.put(route, { body: commands });
    console.log(`[register] ${data.length} comando(s) registrado(s) com sucesso.`);
  } catch (err) {
    // Mostra só código, status e mensagem da API. Nunca o objeto completo da requisição.
    const detail = [err.status, err.code].filter(Boolean).join(' / ');
    fail(`Falha ao registrar comandos${detail ? ` (${detail})` : ''}: ${err.message}`);
  }
})();
