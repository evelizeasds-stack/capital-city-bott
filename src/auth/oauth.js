const config = require('../config');
const { request } = require('./oauthHttp');

// Endpoints oficiais. Confirme na documentação de cada plataforma antes de usar em produção.
const ENDPOINTS = {
  discord: {
    authorize: 'https://discord.com/oauth2/authorize',
    token: 'https://discord.com/api/oauth2/token',
    user: 'https://discord.com/api/users/@me',
    scope: 'identify',
  },
  roblox: {
    authorize: 'https://apis.roblox.com/oauth/v1/authorize',
    token: 'https://apis.roblox.com/oauth/v1/token',
    userinfo: 'https://apis.roblox.com/oauth/v1/userinfo',
    scope: 'openid profile',
  },
};

const TIMEOUT_MS = 10000;

class ProviderError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ProviderError';
  }
}

function isConfigured(provider) {
  const c = config.oauth[provider];
  return Boolean(c && c.clientId && c.clientSecret && c.redirectUri && config.oauth.frontendUrl);
}

function authorizeUrl(provider, state, extra = {}) {
  const c = config.oauth[provider];
  const url = new URL(ENDPOINTS[provider].authorize);
  url.search = new URLSearchParams({
    client_id: c.clientId,
    redirect_uri: c.redirectUri,
    response_type: 'code',
    scope: ENDPOINTS[provider].scope,
    state,
    ...extra,
  }).toString();
  return url.toString();
}

async function postToken(provider, params) {
  const c = config.oauth[provider];
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    redirect_uri: c.redirectUri,
    client_id: c.clientId,
    ...params,
  });
  // Discord exige o client_secret no corpo; o Roblox usa o verificador PKCE, sem segredo.
  if (provider === 'discord') body.set('client_secret', c.clientSecret);
  if (provider === 'roblox') body.set('client_secret', c.clientSecret);

  const res = await request(ENDPOINTS[provider].token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: body.toString(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json || typeof json.access_token !== 'string') {
    throw new ProviderError(`Falha na troca de código (${provider}).`);
  }
  return json.access_token;
}

async function getJson(url, accessToken) {
  const res = await request(url, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json) throw new ProviderError('Falha ao consultar a conta.');
  return json;
}

// Identidade do Discord: sempre vem do endpoint oficial, nunca da URL de retorno.
async function discordIdentity(code) {
  const token = await postToken('discord', { code, client_id: config.oauth.discord.clientId });
  const user = await getJson(ENDPOINTS.discord.user, token);
  if (typeof user.id !== 'string' || !/^\d{5,25}$/.test(user.id)) {
    throw new ProviderError('Identidade Discord inválida.');
  }
  return { id: user.id, username: typeof user.username === 'string' ? user.username.slice(0, 64) : user.id };
}

// Identidade do Roblox: o "sub" do userinfo é o ID oficial do usuário.
async function robloxIdentity(code, codeVerifier) {
  const token = await postToken('roblox', { code, code_verifier: codeVerifier });
  const info = await getJson(ENDPOINTS.roblox.userinfo, token);
  const id = String(info.sub ?? '');
  if (!/^\d{1,20}$/.test(id)) throw new ProviderError('Identidade Roblox inválida.');
  return { id };
}

module.exports = {
  ENDPOINTS,
  ProviderError,
  isConfigured,
  authorizeUrl,
  discordIdentity,
  robloxIdentity,
};
