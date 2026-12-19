const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const support = require('./support');
const { db, payload, resetDb, candidateCookie, adminCookie, startApp, call, newKey } = support;
const dispatcher = require('../src/notifications/dispatcher');
const oauthHttp = require('../src/auth/oauthHttp');

let app;
let base;

before(async () => {
  await resetDb();
  app = await startApp();
  base = app.base;
});
beforeEach(async () => {
  await resetDb();
  dispatcher.setSender(null);
});
after(async () => {
  dispatcher.setSender(null);
  oauthHttp.resetHttpClient();
  if (app) await app.close();
});

async function submitFor(discordId, discordUsername, robloxId) {
  const cookie = await candidateCookie({ discordId, discordUsername, robloxId });
  const r = await call(base, 'POST', '/api/whitelist/applications', {
    cookie, body: payload({ roblox_id: robloxId, discord_username: discordUsername }), headers: { 'Idempotency-Key': newKey() },
  });
  return { r, cookie };
}

describe('duplicidade após aprovação', () => {
  it('candidato já aprovado não consegue enviar outra candidatura', async () => {
    const first = await submitFor('900001', 'aprov.user', '910001');
    assert.equal(first.r.status, 201);
    const mod = await adminCookie({ level: 'moderador', discordId: '900090' });
    const { rows } = await db.query('SELECT id FROM whitelist_applications WHERE protocol = $1', [first.r.json.protocol]);
    await call(base, 'POST', `/api/admin/applications/${rows[0].id}/approve`, { cookie: mod, body: {} });
    const again = await call(base, 'POST', '/api/whitelist/applications', {
      cookie: first.cookie, body: payload({ roblox_id: '910001', discord_username: 'aprov.user' }), headers: { 'Idempotency-Key': newKey() },
    });
    assert.equal(again.status, 409);
    assert.match(again.json.error, /aprovada/);
  });

  it('um Roblox já ligado a uma candidatura aprovada não serve para outra candidatura', async () => {
    const first = await submitFor('900002', 'dono.conta', '910002');
    const mod = await adminCookie({ level: 'moderador', discordId: '900091' });
    const { rows } = await db.query('SELECT id FROM whitelist_applications WHERE protocol = $1', [first.r.json.protocol]);
    await call(base, 'POST', `/api/admin/applications/${rows[0].id}/approve`, { cookie: mod, body: {} });
    // Em produção, o vínculo OAuth impede dois Discord com o mesmo Roblox. Aqui a regra é testada pela aprovação.
    const other = await submitFor('900003', 'outra.pessoa', '910002');
    assert.equal(other.r.status, 409);
  });
});

describe('auditoria do login administrativo', () => {
  it('login negado (conta sem cargo) fica registrado na auditoria', async () => {
    const fake = (url) => {
      const u = String(url);
      const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (u.startsWith('https://discord.com/api/oauth2/token')) return json({ access_token: 'tok-d-950001' });
      if (u === 'https://discord.com/api/users/@me') return json({ id: '950001', username: 'sem.cargo' });
      return new Response('{}', { status: 404 });
    };
    oauthHttp.setHttpClient(fake);
    const start = await fetch(`${base}/api/auth/discord/start?purpose=admin_login`, { redirect: 'manual' });
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    const res = await fetch(`${base}/api/auth/discord/callback?code=dc-950001&state=${state}`, { redirect: 'manual' });
    assert.match(res.headers.get('location'), /erro=sem_permissao/);
    const { rows } = await db.query(`SELECT action, actor_discord_id FROM audit_log WHERE action = 'login_negado'`);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].actor_discord_id, '950001');
    oauthHttp.resetHttpClient();
  });
});

describe('envio de notificações', () => {
  async function approvedApplication(discordId, robloxId) {
    const { r } = await submitFor(discordId, `n.${discordId}`, robloxId);
    const mod = await adminCookie({ level: 'moderador', discordId: '960090' });
    const { rows } = await db.query('SELECT id FROM whitelist_applications WHERE protocol = $1', [r.json.protocol]);
    await call(base, 'POST', `/api/admin/applications/${rows[0].id}/approve`, { cookie: mod, body: {} });
    return { id: rows[0].id, protocol: r.json.protocol };
  }

  it('sem remetente configurado, nada é enviado e a notificação continua pendente', async () => {
    await approvedApplication('961001', '961101');
    const r = await dispatcher.dispatchPending();
    assert.equal(r.skipped, true);
    const { rows } = await db.query(`SELECT status FROM notifications`);
    assert.equal(rows[0].status, 'pendente');
  });

  it('envia ao candidato com protocolo e decisão, sem conteúdo interno', async () => {
    const app1 = await approvedApplication('961002', '961102');
    await call(base, 'POST', `/api/admin/applications/${app1.id}/notes`, {
      cookie: await adminCookie({ level: 'moderador', discordId: '960091' }), body: { body: 'SEGREDO INTERNO' },
    });
    const sent = [];
    dispatcher.setSender(async (m) => sent.push(m));
    const r = await dispatcher.dispatchPending();
    assert.equal(r.sent, 1);
    assert.equal(sent[0].discordUserId, '961002');
    assert.match(sent[0].message, new RegExp(app1.protocol));
    assert.match(sent[0].message, /aprovada/);
    assert.ok(!sent[0].message.includes('SEGREDO INTERNO'));
    const { rows } = await db.query(`SELECT status FROM notifications`);
    assert.equal(rows[0].status, 'enviada');
  });

  it('falha de envio mantém a decisão salva e agenda nova tentativa', async () => {
    const app1 = await approvedApplication('961003', '961103');
    dispatcher.setSender(async () => { throw Object.assign(new Error('Discord indisponível'), { code: 'EAI_AGAIN' }); });
    const r = await dispatcher.dispatchPending();
    assert.equal(r.retry, 1);
    const n = (await db.query(`SELECT status, attempts, last_error FROM notifications`)).rows[0];
    assert.equal(n.status, 'pendente');
    assert.equal(n.attempts, 1);
    assert.match(n.last_error, /EAI_AGAIN/);
    const decision = (await db.query('SELECT status FROM whitelist_applications WHERE id = $1', [app1.id])).rows[0];
    assert.equal(decision.status, 'aprovada', 'a decisão não é desfeita por falha de notificação');
  });

  it('após o limite de tentativas, a notificação vira falha definitiva', async () => {
    await approvedApplication('961004', '961104');
    dispatcher.setSender(async () => { throw new Error('falha'); });
    for (let i = 0; i < dispatcher.MAX_ATTEMPTS; i += 1) await dispatcher.dispatchPending();
    const n = (await db.query(`SELECT status, attempts FROM notifications`)).rows[0];
    assert.equal(n.status, 'falhou');
    assert.equal(n.attempts, dispatcher.MAX_ATTEMPTS);
  });

  it('mensagem de erro não guarda tokens nem segredos', async () => {
    await approvedApplication('961005', '961105');
    const secret = 'Bearer abcdefghijklmnopqrstuvwxyz0123456789';
    dispatcher.setSender(async () => { throw new Error(`falhou com ${secret}`); });
    await dispatcher.dispatchPending();
    const { rows } = await db.query(`SELECT last_error FROM notifications`);
    assert.ok(!rows[0].last_error.includes('abcdefghijklmnopqrstuvwxyz0123456789'));
  });

  it('duas instâncias disparando ao mesmo tempo não enviam a mesma notificação duas vezes', async () => {
    for (let i = 0; i < 4; i += 1) await approvedApplication(`9620${i}0`, `9621${i}0`);
    const counts = {};
    dispatcher.setSender(async ({ discordUserId }) => {
      counts[discordUserId] = (counts[discordUserId] || 0) + 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await Promise.all([dispatcher.dispatchPending(), dispatcher.dispatchPending()]);
    assert.ok(Object.values(counts).every((c) => c === 1), `envios por destinatário: ${JSON.stringify(counts)}`);
    assert.equal(Object.keys(counts).length, 4);
  });
});
