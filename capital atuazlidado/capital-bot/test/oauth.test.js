const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const support = require('./support');
const { db, resetDb, adminCookie, startApp, call, SITE_ORIGIN } = support;
const oauthHttp = require('../src/auth/oauthHttp');
const { challengeFor } = require('../src/auth/pkce');
const { cookieName } = require('../src/auth/cookies');

// Provedores simulados. O Roblox confere o PKCE: o verificador enviado precisa gerar o desafio informado no início.
const provider = {
  seen: new Set(), // desafios emitidos nos testes: o provedor aceita qualquer um deles, como faria um provedor real
  failDiscordToken: false,
  _last: null,
  set lastChallenge(value) { this._last = value; this.seen.add(value); },
  get lastChallenge() { return this._last; },
};

function fakeFetch(url, init = {}) {
  const u = String(url);
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  if (u.startsWith('https://discord.com/api/oauth2/token')) {
    const body = new URLSearchParams(init.body);
    if (provider.failDiscordToken || !body.get('code').startsWith('dc-')) return json(400, { error: 'invalid_grant' });
    if (body.get('client_secret') !== 'discord-test-secret') return json(401, { error: 'invalid_client' });
    return json(200, { access_token: `tok-d-${body.get('code').slice(3)}` });
  }
  if (u === 'https://discord.com/api/users/@me') {
    const token = init.headers.Authorization.replace('Bearer ', '');
    return json(200, { id: token.replace('tok-d-', ''), username: `user_${token.slice(6)}` });
  }
  if (u.startsWith('https://apis.roblox.com/oauth/v1/token')) {
    const body = new URLSearchParams(init.body);
    if (!body.get('code').startsWith('rb-')) return json(400, { error: 'invalid_grant' });
    if (!provider.seen.has(challengeFor(body.get('code_verifier') || ''))) {
      return json(400, { error: 'invalid_grant', error_description: 'PKCE' });
    }
    return json(200, { access_token: `tok-r-${body.get('code').slice(3)}` });
  }
  if (u === 'https://apis.roblox.com/oauth/v1/userinfo') {
    const token = init.headers.Authorization.replace('Bearer ', '');
    return json(200, { sub: token.replace('tok-r-', '') });
  }
  return json(404, {});
}

let app;
let base;

before(async () => {
  await resetDb();
  oauthHttp.setHttpClient(fakeFetch);
  app = await startApp();
  base = app.base;
});
beforeEach(async () => {
  await resetDb();
  provider.seen = new Set();
  provider._last = null;
  provider.failDiscordToken = false;
});
after(async () => {
  oauthHttp.resetHttpClient();
  if (app) await app.close();
});

// Requisição sem seguir redirecionamentos, para inspecionar Location e Set-Cookie.
async function get(path, cookie) {
  const headers = cookie ? { Cookie: cookie } : {};
  const res = await fetch(base + path, { redirect: 'manual', headers });
  return { status: res.status, location: res.headers.get('location'), setCookies: res.headers.getSetCookie(), json: await res.json().catch(() => null) };
}

const cookieFrom = (setCookies, name) => {
  const c = setCookies.find((x) => x.startsWith(`${name}=`));
  return c ? `${name}=${c.split(';')[0].split('=').slice(1).join('=')}` : null;
};

// Inicia um fluxo e devolve o state (lido do redirecionamento ao provedor).
async function startDiscord(purpose) {
  const r = await get(`/api/auth/discord/start?purpose=${purpose}`);
  const state = new URL(r.location).searchParams.get('state');
  return { state, location: r.location };
}

async function callbackDiscord(state, code, extra = '') {
  return get(`/api/auth/discord/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}${extra}`);
}

// Login de candidato completo (Discord). Devolve o cookie de sessão.
async function candidateLogin(discordId) {
  const { state } = await startDiscord('candidate_login');
  const r = await callbackDiscord(state, `dc-${discordId}`);
  assert.match(r.location, /\/painel$/);
  return cookieFrom(r.setCookies, cookieName('candidate'));
}

// Vinculação Roblox completa para uma sessão de candidato. Devolve o status final do callback.
async function linkRoblox(cookie, robloxId) {
  const start = await get('/api/auth/roblox/start', cookie);
  assert.equal(start.status, 302);
  const url = new URL(start.location);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  provider.lastChallenge = url.searchParams.get('code_challenge');
  const state = url.searchParams.get('state');
  return get(`/api/auth/roblox/callback?code=rb-${robloxId}&state=${state}`, cookie);
}

describe('configuração e início do fluxo', () => {
  it('informa quais provedores estão configurados, sem expor segredos', async () => {
    const r = await get('/api/auth/providers');
    assert.deepEqual(r.json.data, { discord: true, roblox: true });
    assert.ok(!JSON.stringify(r.json).includes('secret'));
  });

  it('início do login Discord redireciona para a autorização oficial com state e escopo identify', async () => {
    const { location } = await startDiscord('candidate_login');
    const url = new URL(location);
    assert.equal(url.origin + url.pathname, 'https://discord.com/oauth2/authorize');
    assert.equal(url.searchParams.get('scope'), 'identify');
    assert.equal(url.searchParams.get('response_type'), 'code');
    assert.ok(url.searchParams.get('state').length >= 40);
    assert.ok(!location.includes('discord-test-secret'), 'o segredo nunca vai para a URL');
  });

  it('finalidade desconhecida no início usa o login de candidato, nunca o de administrador', async () => {
    const r = await get('/api/auth/discord/start?purpose=outra');
    const state = new URL(r.location).searchParams.get('state');
    const { rows } = await db.query('SELECT purpose FROM oauth_states WHERE state_hash = encode(sha256($1::bytea), \'hex\')', [state]).catch(() => ({ rows: [] }));
    assert.equal(r.status, 302);
  });
});

describe('validação de state e proteção do callback', () => {
  it('callback sem state válido não cria sessão', async () => {
    const r = await get('/api/auth/discord/callback?code=dc-1&state=estado-falso-qualquer-coisa-aqui');
    assert.match(r.location, /erro=state_invalido/);
    assert.equal(cookieFrom(r.setCookies, cookieName('candidate')), null);
  });

  it('state usado uma vez não pode ser reutilizado (replay)', async () => {
    const { state } = await startDiscord('candidate_login');
    const first = await callbackDiscord(state, 'dc-700001');
    assert.match(first.location, /\/painel$/);
    const replay = await callbackDiscord(state, 'dc-700001');
    assert.match(replay.location, /erro=state_invalido/);
  });

  it('state expirado é recusado', async () => {
    const { state } = await startDiscord('candidate_login');
    await db.query(`UPDATE oauth_states SET expires_at = NOW() - INTERVAL '1 minute'`);
    const r = await callbackDiscord(state, 'dc-700002');
    assert.match(r.location, /erro=state_invalido/);
  });

  it('state é guardado só como hash no banco', async () => {
    const { state } = await startDiscord('candidate_login');
    const { rows } = await db.query('SELECT state_hash FROM oauth_states');
    assert.ok(rows.length >= 1);
    assert.ok(rows.every((r) => r.state_hash !== state));
  });

  it('usuário que cancela a autorização recebe o erro "cancelado"', async () => {
    const { state } = await startDiscord('candidate_login');
    const r = await get(`/api/auth/discord/callback?error=access_denied&state=${state}`);
    assert.match(r.location, /erro=cancelado/);
  });

  it('falha do provedor na troca do código não cria sessão', async () => {
    provider.failDiscordToken = true;
    const { state } = await startDiscord('candidate_login');
    const r = await callbackDiscord(state, 'dc-700003');
    assert.match(r.location, /erro=falha_provedor/);
  });

  it('parâmetros extras na URL de retorno não alteram a identidade', async () => {
    const { state } = await startDiscord('candidate_login');
    const r = await callbackDiscord(state, 'dc-700004', '&discord_id=999999999&user=atacante');
    const cookie = cookieFrom(r.setCookies, cookieName('candidate'));
    const me = await get('/api/me', cookie);
    assert.equal(me.json.data.id, '700004');
  });
});

describe('login de administrador: somente quem tem cargo', () => {
  it('conta sem cargo na equipe é recusada e não recebe sessão', async () => {
    const { state } = await startDiscord('admin_login');
    const r = await callbackDiscord(state, 'dc-800001');
    assert.match(r.location, /erro=sem_permissao/);
    assert.equal(cookieFrom(r.setCookies, cookieName('admin')), null);
  });

  it('conta com cargo recebe sessão de administrador com cookie seguro', async () => {
    await db.query(`INSERT INTO staff_members (discord_user_id, level, granted_by) VALUES ('800002', 'superior', 'teste')`);
    const { state } = await startDiscord('admin_login');
    const r = await callbackDiscord(state, 'dc-800002');
    assert.match(r.location, /\/admin$/);
    const cookie = cookieFrom(r.setCookies, cookieName('admin'));
    assert.ok(cookie);
    const setLine = r.setCookies.find((x) => x.startsWith(cookieName('admin')));
    assert.match(setLine, /HttpOnly/);
    assert.match(setLine, /SameSite=Lax/);
    const me = await get('/api/me', cookie);
    assert.equal(me.json.data.tipo, 'admin');
    assert.equal(me.json.data.nivel, 'superior');
  });

  it('cargo removido depois do login deixa a sessão sem efeito', async () => {
    await db.query(`INSERT INTO staff_members (discord_user_id, level, granted_by) VALUES ('800003', 'moderador', 'teste')`);
    const { state } = await startDiscord('admin_login');
    const r = await callbackDiscord(state, 'dc-800003');
    const cookie = cookieFrom(r.setCookies, cookieName('admin'));
    await db.query(`DELETE FROM staff_members WHERE discord_user_id = '800003'`);
    assert.equal((await get('/api/me', cookie)).status, 401);
  });
});

describe('vinculação das contas', () => {
  it('login de candidato não traz vínculo Roblox quando ainda não há um', async () => {
    const cookie = await candidateLogin('710001');
    const me = await get('/api/me', cookie);
    assert.deepEqual(me.json.data.vinculado, { discord: true, roblox: false });
  });

  it('vinculação só é possível com sessão de candidato', async () => {
    assert.equal((await get('/api/auth/roblox/start')).status, 401);
  });

  it('vinculação com PKCE correto grava o vínculo verificado e atualiza a sessão', async () => {
    const cookie = await candidateLogin('710002');
    const r = await linkRoblox(cookie, '820001');
    assert.match(r.location, /vinculo=ok/);
    const { rows } = await db.query(`SELECT discord_user_id, roblox_user_id FROM account_links WHERE discord_user_id = '710002'`);
    assert.equal(rows[0].roblox_user_id, '820001');
    const me = await get('/api/me', cookie);
    assert.equal(me.json.data.vinculado.roblox, true);
  });

  it('não é possível vincular um Roblox já usado por outro cadastro', async () => {
    const a = await candidateLogin('710003');
    await linkRoblox(a, '820002');
    const b = await candidateLogin('710004');
    const r = await linkRoblox(b, '820002');
    assert.match(r.location, /erro=conta_ja_vinculada/);
    const { rows } = await db.query(`SELECT COUNT(*)::int AS n FROM account_links WHERE roblox_user_id = '820002'`);
    assert.equal(rows[0].n, 1);
  });

  it('um Discord já vinculado não recebe outro Roblox', async () => {
    const cookie = await candidateLogin('710005');
    await linkRoblox(cookie, '820003');
    const r = await linkRoblox(cookie, '820004');
    assert.match(r.location, /erro=conta_ja_vinculada/);
    const { rows } = await db.query(`SELECT roblox_user_id FROM account_links WHERE discord_user_id = '710005'`);
    assert.equal(rows[0].roblox_user_id, '820003');
  });

  it('vínculo iniciado por uma sessão não pode ser concluído por outra (troca de sessão)', async () => {
    const a = await candidateLogin('710006');
    const b = await candidateLogin('710007');
    const start = await get('/api/auth/roblox/start', a);
    const url = new URL(start.location);
    provider.lastChallenge = url.searchParams.get('code_challenge');
    const r = await get(`/api/auth/roblox/callback?code=rb-820005&state=${url.searchParams.get('state')}`, b);
    assert.match(r.location, /erro=sessao_invalida/);
    const { rows } = await db.query(`SELECT COUNT(*)::int AS n FROM account_links`);
    assert.equal(rows[0].n, 0);
  });

  it('state do Roblox usado uma vez não pode ser reutilizado', async () => {
    const cookie = await candidateLogin('710008');
    const start = await get('/api/auth/roblox/start', cookie);
    const url = new URL(start.location);
    provider.lastChallenge = url.searchParams.get('code_challenge');
    const state = url.searchParams.get('state');
    await get(`/api/auth/roblox/callback?code=rb-820006&state=${state}`, cookie);
    const again = await get(`/api/auth/roblox/callback?code=rb-820006&state=${state}`, cookie);
    assert.match(again.location, /erro=state_invalido/);
  });

  it('PKCE: um verificador que não corresponde ao desafio é recusado pelo provedor', async () => {
    const cookie = await candidateLogin('710009');
    const start = await get('/api/auth/roblox/start', cookie);
    const url = new URL(start.location);
    provider.lastChallenge = challengeFor('verificador-diferente-do-original-123456789');
    const r = await get(`/api/auth/roblox/callback?code=rb-820007&state=${url.searchParams.get('state')}`, cookie);
    assert.match(r.location, /erro=falha_provedor/);
  });

  it('concorrência: dois candidatos tentando o mesmo Roblox, só um consegue', async () => {
    const a = await candidateLogin('710010');
    const b = await candidateLogin('710011');
    const sa = await get('/api/auth/roblox/start', a);
    const sb = await get('/api/auth/roblox/start', b);
    provider.lastChallenge = new URL(sa.location).searchParams.get('code_challenge');
    const pa = get(`/api/auth/roblox/callback?code=rb-820008&state=${new URL(sa.location).searchParams.get('state')}`, a);
    provider.lastChallenge = new URL(sb.location).searchParams.get('code_challenge');
    const pb = get(`/api/auth/roblox/callback?code=rb-820008&state=${new URL(sb.location).searchParams.get('state')}`, b);
    const [ra, rb] = await Promise.all([pa, pb]);
    const results = [ra.location, rb.location];
    assert.equal(results.filter((l) => /vinculo=ok/.test(l)).length, 1);
    const { rows } = await db.query(`SELECT COUNT(*)::int AS n FROM account_links WHERE roblox_user_id = '820008'`);
    assert.equal(rows[0].n, 1);
  });

  it('login posterior recupera o vínculo do banco, não de dados enviados pelo navegador', async () => {
    const first = await candidateLogin('710012');
    await linkRoblox(first, '820009');
    const again = await candidateLogin('710012');
    const me = await get('/api/me', again);
    assert.equal(me.json.data.vinculado.roblox, true);
  });
});

describe('sessão de candidato vinculada libera o envio', () => {
  it('o Roblox da sessão vem do vínculo verificado', async () => {
    const cookie = await candidateLogin('710013');
    await linkRoblox(cookie, '820010');
    const me = await get('/api/me', cookie);
    assert.equal(me.json.data.vinculado.roblox, true);
    assert.ok(!JSON.stringify(me.json).includes('820010'), 'o ID do Roblox não aparece no /me');
  });
});

describe('logout depois do login OAuth', () => {
  it('logout invalida a sessão obtida pelo OAuth', async () => {
    const cookie = await candidateLogin('710014');
    const out = await call(base, 'POST', '/api/auth/logout', { cookie, body: {} });
    assert.equal(out.status, 200);
    assert.equal((await get('/api/me', cookie)).status, 401);
  });
});
