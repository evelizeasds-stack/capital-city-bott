const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const path = require('node:path');
const support = require('./support');
const { db, resetDb, candidateCookie, adminCookie, startApp, call, SITE_ORIGIN } = support;
const { buildSetCookie } = require('../src/auth/cookies');

let app;
let base;
const EVIL = 'https://evil.example';

before(async () => {
  await resetDb();
  app = await startApp();
  base = app.base;
});
beforeEach(async () => {
  await resetDb();
});
after(async () => {
  if (app) await app.close();
});

async function preflight(origin) {
  const headers = { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,idempotency-key' };
  const res = await fetch(`${base}/api/whitelist/applications`, { method: 'OPTIONS', headers });
  return res;
}

describe('CORS: só o site oficial recebe credenciais', () => {
  it('origem oficial recebe ACAO explícita e credenciais', async () => {
    const res = await fetch(`${base}/health`, { headers: { Origin: SITE_ORIGIN } });
    assert.equal(res.headers.get('access-control-allow-origin'), SITE_ORIGIN);
    assert.equal(res.headers.get('access-control-allow-credentials'), 'true');
    assert.match(res.headers.get('vary') || '', /Origin/);
  });

  it('origem estranha não recebe ACAO nem credenciais', async () => {
    const res = await fetch(`${base}/health`, { headers: { Origin: EVIL } });
    assert.equal(res.headers.get('access-control-allow-origin'), null);
    assert.equal(res.headers.get('access-control-allow-credentials'), null);
  });

  it('nunca usa curinga junto com credenciais', async () => {
    const res = await fetch(`${base}/health`, { headers: { Origin: EVIL } });
    assert.notEqual(res.headers.get('access-control-allow-origin'), '*');
  });

  it('preflight da origem oficial libera Idempotency-Key (sem isso o envio é bloqueado pelo navegador)', async () => {
    const res = await preflight(SITE_ORIGIN);
    assert.equal(res.status, 204);
    assert.match(res.headers.get('access-control-allow-headers') || '', /Idempotency-Key/i);
    assert.equal(res.headers.get('access-control-allow-origin'), SITE_ORIGIN);
  });

  it('preflight de origem estranha não recebe permissão', async () => {
    const res = await preflight(EVIL);
    assert.equal(res.headers.get('access-control-allow-origin'), null);
  });
});

describe('proteção contra CSRF nas ações que mudam dados', () => {
  it('POST com origem estranha é recusado mesmo sem cookie', async () => {
    const r = await call(base, 'POST', '/api/auth/logout', { origin: EVIL, body: {} });
    assert.equal(r.status, 403);
  });

  it('POST com cookie de sessão e sem origem é recusado', async () => {
    const cookie = await candidateCookie();
    const res = await fetch(`${base}/api/auth/logout`, {
      method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: '{}',
    });
    assert.equal(res.status, 403);
  });

  it('POST com origem oficial é aceito', async () => {
    const cookie = await candidateCookie();
    const r = await call(base, 'POST', '/api/auth/logout', { cookie, body: {} });
    assert.equal(r.status, 200);
  });

  it('origem estranha não consegue cancelar candidatura mesmo com cookie válido', async () => {
    const cookie = await candidateCookie();
    const r = await call(base, 'POST', '/api/candidate/applications/CC-2026-AAAAAA/cancel', { cookie, origin: EVIL, body: {} });
    assert.equal(r.status, 403);
  });
});

describe('atributos dos cookies de sessão', () => {
  it('modo de desenvolvimento: HttpOnly, SameSite=Lax, sem Secure', () => {
    const header = buildSetCookie('cc_admin', 'abc', { maxAgeSec: 60 });
    assert.match(header, /HttpOnly/);
    assert.match(header, /SameSite=Lax/);
    assert.match(header, /Path=\//);
    assert.doesNotMatch(header, /Secure/);
  });

  it('modo de produção: Secure e prefixo __Host- (verificado em processo separado)', () => {
    const out = execFileSync(process.execPath, ['-e', `
      const { cookieName, buildSetCookie } = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'auth', 'cookies.js'))});
      process.stdout.write(cookieName('admin') + '|' + buildSetCookie(cookieName('admin'), 'x', { maxAgeSec: 60 }));
    `], {
      env: { ...process.env, NODE_ENV: 'production', COOKIE_SECURE: 'true', COOKIE_SAMESITE: 'lax', DISCORD_TOKEN: 't', DISCORD_CLIENT_ID: '1', DATABASE_URL: 'postgres://x', BOT_API_TOKEN: 'c'.repeat(40) },
    }).toString();
    const [name, header] = out.split('|');
    assert.equal(name, '__Host-cc_admin');
    assert.match(header, /Secure/);
    assert.match(header, /HttpOnly/);
    assert.match(header, /SameSite=Lax/);
  });

  it('SameSite=None sem Secure é recusado na inicialização', () => {
    const res = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(__dirname, '..', 'src', 'config', 'index.js'))})`], {
      env: { ...process.env, NODE_ENV: 'production', COOKIE_SAMESITE: 'none', COOKIE_SECURE: 'false', DISCORD_TOKEN: 't', DISCORD_CLIENT_ID: '1', DATABASE_URL: 'postgres://x', BOT_API_TOKEN: 'c'.repeat(40) },
    });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr.toString(), /COOKIE_SAMESITE=none exige COOKIE_SECURE=true/);
  });

  it('valor inválido de SameSite é recusado na inicialização', () => {
    const res = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(__dirname, '..', 'src', 'config', 'index.js'))})`], {
      env: { ...process.env, COOKIE_SAMESITE: 'qualquer', DISCORD_TOKEN: 't', DISCORD_CLIENT_ID: '1', DATABASE_URL: 'postgres://x', BOT_API_TOKEN: 'c'.repeat(40) },
    });
    assert.notEqual(res.status, 0);
  });

  it('logout envia cookies expirados (Max-Age=0) para o navegador', async () => {
    const cookie = await candidateCookie();
    const r = await call(base, 'POST', '/api/auth/logout', { cookie, body: {} });
    const setCookies = r.headers.getSetCookie();
    assert.ok(setCookies.some((c) => /cc_candidate=/.test(c) && /Max-Age=0/.test(c) && /HttpOnly/.test(c)));
  });
});

describe('/api/me: identidade sem dados sensíveis', () => {
  it('sem sessão retorna 401', async () => {
    assert.equal((await call(base, 'GET', '/api/me')).status, 401);
  });

  it('administrador recebe tipo e nível, sem token nem hash', async () => {
    const cookie = await adminCookie({ level: 'superior', discordId: '500000001' });
    const r = await call(base, 'GET', '/api/me', { cookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.data.tipo, 'admin');
    assert.equal(r.json.data.nivel, 'superior');
    const text = JSON.stringify(r.json);
    assert.ok(!text.includes(cookie.split('=')[1]), 'o token não aparece na resposta');
    assert.ok(!/token_hash|hash|password/i.test(text));
  });

  it('candidato recebe apenas se tem Roblox vinculado, não o ID do Roblox', async () => {
    const cookie = await candidateCookie({ robloxId: '424242', discordUsername: 'me.user' });
    const r = await call(base, 'GET', '/api/me', { cookie });
    assert.equal(r.json.data.tipo, 'candidato');
    assert.deepEqual(r.json.data.vinculado, { discord: true, roblox: true });
    assert.ok(!JSON.stringify(r.json).includes('424242'));
  });

  it('sessão de administrador de quem já não é da equipe retorna 401', async () => {
    const cookie = await adminCookie({ level: 'moderador', discordId: '500000002' });
    await db.query(`DELETE FROM staff_members WHERE discord_user_id = '500000002'`);
    assert.equal((await call(base, 'GET', '/api/me', { cookie })).status, 401);
  });
});

describe('segurança da API em geral', () => {
  it('erro interno não expõe detalhes ao cliente', async () => {
    const r = await call(base, 'GET', '/api/admin/applications/9999999999999999999');
    assert.ok(!JSON.stringify(r.json || {}).includes('stack'));
  });
});
