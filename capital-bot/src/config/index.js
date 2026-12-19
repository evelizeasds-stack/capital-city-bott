require('dotenv').config();

const REQUIRED = ['DISCORD_TOKEN', 'DISCORD_CLIENT_ID', 'DATABASE_URL', 'BOT_API_TOKEN'];

function list(value) {
  return (value || '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

// TRUST_PROXY: número de proxies confiáveis à frente do bot (Railway = 1).
// 'false' desliga a confiança. Valor inválido cai no padrão seguro (1).
function parseTrustProxy(raw) {
  if (raw === undefined || raw === '') return 1;
  if (raw === 'false') return false;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : 1;
}

function positiveInt(raw, fallback) {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

// SameSite: Lax (mesmo site, padrão recomendado) | Strict | None (cross-site; exige Secure).
function parseSameSite(raw) {
  const map = { lax: 'Lax', strict: 'Strict', none: 'None' };
  const key = String(raw || 'lax').toLowerCase();
  if (!map[key]) throw new Error('COOKIE_SAMESITE inválido. Use lax, strict ou none.');
  return map[key];
}

function parseSecure(raw, isProduction) {
  if (raw === undefined || raw === '') return isProduction;
  return raw === 'true';
}

function validate() {
  const missing = REQUIRED.filter((key) => !process.env[key] || !process.env[key].trim());
  if (missing.length) {
    throw new Error(`Variáveis obrigatórias ausentes: ${missing.join(', ')}`);
  }
  if (process.env.BOT_API_TOKEN.length < 32) {
    throw new Error('BOT_API_TOKEN precisa ter pelo menos 32 caracteres.');
  }
}

validate();

const config = Object.freeze({
  env: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',
  port: Number(process.env.PORT) || 3000,
  logLevel: process.env.LOG_LEVEL || 'info',

  discord: {
    token: process.env.DISCORD_TOKEN,
    clientId: process.env.DISCORD_CLIENT_ID,
    guildId: process.env.DISCORD_GUILD_ID || null,
    adminRoleIds: list(process.env.DISCORD_ADMIN_ROLE_IDS),
    superiorRoleIds: list(process.env.DISCORD_SUPERIOR_ROLE_IDS),
    ownerDiscordId: process.env.OWNER_DISCORD_ID || null,
    logChannelId: process.env.DISCORD_LOG_CHANNEL_ID || null,
  },

  database: {
    url: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_SSL === 'true',
    sslCa: process.env.DATABASE_SSL_CA ? process.env.DATABASE_SSL_CA.replace(/\\n/g, '\n') : null,
    sslRejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false',
  },

  api: {
    botToken: process.env.BOT_API_TOKEN,
    allowedOrigin: process.env.ALLOWED_ORIGIN || null,
    trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  },

  // OAuth oficial. Sem estas variáveis, os logins respondem "não configurado" (nada é simulado).
  oauth: Object.freeze({
    frontendUrl: (process.env.FRONTEND_URL || process.env.ALLOWED_ORIGIN || '').replace(/\/$/, '') || null,
    discord: Object.freeze({
      clientId: process.env.DISCORD_OAUTH_CLIENT_ID || null,
      clientSecret: process.env.DISCORD_OAUTH_CLIENT_SECRET || null,
      redirectUri: process.env.DISCORD_OAUTH_REDIRECT_URI || null,
    }),
    roblox: Object.freeze({
      clientId: process.env.ROBLOX_OAUTH_CLIENT_ID || null,
      clientSecret: process.env.ROBLOX_OAUTH_CLIENT_SECRET || null,
      redirectUri: process.env.ROBLOX_OAUTH_REDIRECT_URI || null,
    }),
  }),

  cookies: (() => {
    const sameSite = parseSameSite(process.env.COOKIE_SAMESITE);
    const secure = parseSecure(process.env.COOKIE_SECURE, process.env.NODE_ENV === 'production');
    if (sameSite === 'None' && !secure) {
      throw new Error('COOKIE_SAMESITE=none exige COOKIE_SECURE=true (o navegador rejeita cookies None sem Secure).');
    }
    return Object.freeze({ sameSite, secure });
  })(),

  whitelist: {
    // Envios permitidos por IP dentro da janela. Protege contra abuso e envios acidentais repetidos.
    rateLimitMax: positiveInt(process.env.WHITELIST_RATE_LIMIT_MAX, 5),
    rateLimitWindowMs: 15 * 60 * 1000,
  },
});

module.exports = config;
