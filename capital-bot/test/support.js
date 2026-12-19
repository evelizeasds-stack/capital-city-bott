// Ambiente de teste compartilhado. Carregue este arquivo ANTES dos módulos do projeto.
const TEST_DB = process.env.TEST_DATABASE_URL || '';
if (!/capital_test/.test(TEST_DB)) {
  throw new Error('Defina TEST_DATABASE_URL com um banco chamado capital_test. Nunca use o banco de produção nos testes.');
}

process.env.NODE_ENV = 'test';
process.env.DISCORD_TOKEN = 'token-de-teste';
process.env.DISCORD_CLIENT_ID = '1';
process.env.DATABASE_URL = TEST_DB;
process.env.BOT_API_TOKEN = 'b'.repeat(40);
process.env.ALLOWED_ORIGIN = 'https://site-de-teste.example';
process.env.WHITELIST_RATE_LIMIT_MAX = '1000';
process.env.LOG_LEVEL = 'error';
// OAuth de teste: credenciais fictícias. Os provedores são simulados em test/oauth.test.js.
process.env.DISCORD_OAUTH_CLIENT_ID = 'discord-test-client';
process.env.DISCORD_OAUTH_CLIENT_SECRET = 'discord-test-secret';
process.env.DISCORD_OAUTH_REDIRECT_URI = 'https://api.test.example/api/auth/discord/callback';
process.env.ROBLOX_OAUTH_CLIENT_ID = 'roblox-test-client';
process.env.ROBLOX_OAUTH_CLIENT_SECRET = 'roblox-test-secret';
process.env.ROBLOX_OAUTH_REDIRECT_URI = 'https://api.test.example/api/auth/roblox/callback';
process.env.FRONTEND_URL = 'https://site-de-teste.example';

const db = require('../src/database');
const { runMigrations } = require('../src/database/migrate');
const { createApp } = require('../src/api/server');
const { createSession } = require('../src/auth/session');
const { QUESTIONS } = require('../src/whitelist/questions');

function validAnswers(overrides = {}) {
  const answers = {};
  for (const q of QUESTIONS) {
    if (q.type === 'checkbox') answers[q.id] = true;
    else if (q.type === 'number') answers[q.id] = q.min + 6;
    else if (q.type === 'select') answers[q.id] = q.options[0];
    else if (q.id === 'roblox_id') answers[q.id] = '123456';
    else if (q.id === 'discord_username') answers[q.id] = 'teste.user';
    else if (q.id === 'full_name') answers[q.id] = 'Teste Silva';
    else answers[q.id] = q.required ? 'a'.repeat(Math.max(q.minLength || 20, 20)) : '';
  }
  return { ...answers, ...overrides };
}

function payload(answerOverrides = {}, topOverrides = {}) {
  const answers = validAnswers(answerOverrides);
  return {
    full_name: answers.full_name,
    age: answers.age,
    character_name: answers.character_name,
    roblox_id: answers.roblox_id,
    discord_username: answers.discord_username,
    answers,
    ...topOverrides,
  };
}

const TABLES_TO_RESET = [
  'whitelist_applications', 'application_events', 'application_notes', 'audit_log',
  'notifications', 'auth_sessions', 'rate_limit_hits', 'staff_members', 'account_links', 'oauth_states',
];

async function resetDb() {
  await runMigrations();
  await db.query(`TRUNCATE ${TABLES_TO_RESET.join(', ')} RESTART IDENTITY CASCADE`);
}

let counter = 0;

// Sessão de candidato verificada (simula o resultado do OAuth da Fase 2).
async function candidateCookie({ robloxId = '123456', discordUsername = 'teste.user', discordId, withIdentity = true } = {}) {
  counter += 1;
  const { token } = await createSession({
    purpose: 'candidate',
    discordUserId: discordId || `9000${String(counter).padStart(4, '0')}`,
    discordUsername,
    displayName: discordUsername,
    robloxUserId: withIdentity ? robloxId : null,
  });
  return `cc_candidate=${token}`;
}

// Administrador com cargo ativo na tabela de cargos (como em produção).
async function adminCookie({ level = 'moderador', discordId = '800001' } = {}) {
  await db.query(
    `INSERT INTO staff_members (discord_user_id, level, granted_by) VALUES ($1, $2, 'teste')
     ON CONFLICT (discord_user_id) DO UPDATE SET level = EXCLUDED.level`,
    [discordId, level]
  );
  const { token } = await createSession({ purpose: 'admin', discordUserId: discordId, displayName: `Admin ${level}`, level });
  return `cc_admin=${token}`;
}

async function startApp() {
  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((resolve) => server.close(resolve)) };
}

const SITE_ORIGIN = 'https://site-de-teste.example';

async function call(base, method, path, { cookie, body, headers = {}, raw, contentType = 'application/json', origin = SITE_ORIGIN } = {}) {
  const h = { Origin: origin, ...headers };
  if (cookie) h.Cookie = cookie;
  let data;
  if (raw !== undefined) {
    h['Content-Type'] = contentType;
    data = raw;
  } else if (body !== undefined) {
    h['Content-Type'] = 'application/json';
    data = JSON.stringify(body);
  }
  const res = await fetch(base + path, { method, headers: h, body: data });
  const json = await res.json().catch(() => null);
  return { status: res.status, json, headers: res.headers };
}

function newKey() {
  return `k-${Date.now()}-${Math.random().toString(36).slice(2, 12)}-${counter++}`;
}

module.exports = {
  db, payload, validAnswers, resetDb, candidateCookie, adminCookie, startApp, call, newKey, SITE_ORIGIN,
};
