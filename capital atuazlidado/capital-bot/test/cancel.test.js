const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const support = require('./support');
const { db, payload, resetDb, candidateCookie, adminCookie, startApp, call, newKey } = support;

let app;
let base;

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

async function seed({ discordId = '200000001', robloxId = '123456', discordUsername = 'teste.user' } = {}) {
  const cookie = await candidateCookie({ discordId, robloxId, discordUsername });
  const r = await call(base, 'POST', '/api/whitelist/applications', {
    cookie,
    body: payload({ roblox_id: robloxId, discord_username: discordUsername }),
    headers: { 'Idempotency-Key': newKey() },
  });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  const { rows } = await db.query('SELECT id, status FROM whitelist_applications WHERE protocol = $1', [r.json.protocol]);
  return { protocol: r.json.protocol, id: rows[0].id, cookie, discordId };
}

const cancel = (protocol, cookie) => call(base, 'POST', `/api/candidate/applications/${protocol}/cancel`, { cookie, body: {} });
const statusOf = async (id) => (await db.query('SELECT status FROM whitelist_applications WHERE id = $1', [id])).rows[0].status;

describe('cancelamento pelo candidato', () => {
  it('cancela a própria candidatura em análise e registra evento público e auditoria', async () => {
    const a = await seed();
    const r = await cancel(a.protocol, a.cookie);
    assert.equal(r.status, 200);
    assert.equal(r.json.data.status, 'cancelada');
    assert.equal(await statusOf(a.id), 'cancelada');
    const ev = await db.query(`SELECT visibility, action FROM application_events WHERE application_id = $1 AND action = 'cancelada'`, [a.id]);
    assert.equal(ev.rows[0].visibility, 'publico');
    const au = await db.query(`SELECT actor_discord_id FROM audit_log WHERE action = 'cancelar_candidatura'`);
    assert.equal(au.rows[0].actor_discord_id, a.discordId);
  });

  it('cancelar não é reprovação: sem motivo, sem janela de 48 horas', async () => {
    const a = await seed();
    await cancel(a.protocol, a.cookie);
    const { rows } = await db.query('SELECT rejection_reason, reject_until, decided_at FROM whitelist_applications WHERE id = $1', [a.id]);
    assert.equal(rows[0].rejection_reason, null);
    assert.equal(rows[0].reject_until, null);
    assert.equal(rows[0].decided_at, null);
  });

  it('após cancelar, o próprio candidato pode enviar de novo imediatamente', async () => {
    const a = await seed();
    await cancel(a.protocol, a.cookie);
    const again = await call(base, 'POST', '/api/whitelist/applications', {
      cookie: a.cookie, body: payload(), headers: { 'Idempotency-Key': newKey() },
    });
    assert.equal(again.status, 201);
  });

  it('após cancelar, outra pessoa pode usar o mesmo Roblox (a pendência foi encerrada)', async () => {
    const a = await seed({ discordId: '200000010', discordUsername: 'primeiro.user' });
    await cancel(a.protocol, a.cookie);
    const other = await candidateCookie({ discordId: '200000011', discordUsername: 'segundo.user', robloxId: '123456' });
    const r = await call(base, 'POST', '/api/whitelist/applications', {
      cookie: other, body: payload({ discord_username: 'segundo.user' }), headers: { 'Idempotency-Key': newKey() },
    });
    assert.equal(r.status, 201);
  });

  it('não cancela duas vezes', async () => {
    const a = await seed();
    await cancel(a.protocol, a.cookie);
    assert.equal((await cancel(a.protocol, a.cookie)).status, 409);
  });

  it('não cancela candidatura já aprovada', async () => {
    const a = await seed();
    const admin = await adminCookie({ level: 'moderador', discordId: '200000090' });
    await call(base, 'POST', `/api/admin/applications/${a.id}/approve`, { cookie: admin, body: {} });
    const r = await cancel(a.protocol, a.cookie);
    assert.equal(r.status, 409);
    assert.equal(await statusOf(a.id), 'aprovada');
  });

  it('exige sessão de candidato', async () => {
    const a = await seed();
    assert.equal((await call(base, 'POST', `/api/candidate/applications/${a.protocol}/cancel`, { body: {} })).status, 401);
    assert.equal(await statusOf(a.id), 'em_analise');
  });
});

describe('isolamento: um candidato não cancela candidatura de outro', () => {
  it('protocolo de outra pessoa retorna 404 e nada muda', async () => {
    const a = await seed({ discordId: '300000001', discordUsername: 'alpha.one', robloxId: '111111' });
    const b = await seed({ discordId: '300000002', discordUsername: 'beta.two', robloxId: '222222' });
    const r = await cancel(a.protocol, b.cookie);
    assert.equal(r.status, 404);
    assert.equal(await statusOf(a.id), 'em_analise');
  });

  it('protocolo inexistente e protocolo de outra pessoa têm a mesma resposta', async () => {
    const a = await seed({ discordId: '300000003', discordUsername: 'gamma.three', robloxId: '333333' });
    const b = await seed({ discordId: '300000004', discordUsername: 'delta.four', robloxId: '444444' });
    const other = await cancel(a.protocol, b.cookie);
    const missing = await cancel('CC-2026-ZZZZZZ', b.cookie);
    assert.equal(other.status, missing.status);
    assert.equal(other.json.error, missing.json.error);
  });

  it('formato de protocolo inválido retorna 404', async () => {
    const a = await seed();
    assert.equal((await cancel('../../etc', a.cookie)).status, 404);
  });
});

describe('concorrência entre cancelamento e decisão da equipe', () => {
  it('cancelamento e aprovação simultâneos: exatamente um tem efeito', async () => {
    const a = await seed({ discordId: '400000001', discordUsername: 'race.one', robloxId: '555555' });
    const admin = await adminCookie({ level: 'moderador', discordId: '400000090' });
    const results = await Promise.all([
      cancel(a.protocol, a.cookie),
      call(base, 'POST', `/api/admin/applications/${a.id}/approve`, { cookie: admin, body: {} }),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    const finalStatus = await statusOf(a.id);
    assert.ok(finalStatus === 'cancelada' || finalStatus === 'aprovada');
  });

  it('dois cancelamentos simultâneos: um único efeito', async () => {
    const a = await seed({ discordId: '400000002', discordUsername: 'race.two', robloxId: '666666' });
    const results = await Promise.all([cancel(a.protocol, a.cookie), cancel(a.protocol, a.cookie)]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    const { rows } = await db.query(`SELECT COUNT(*)::int AS n FROM application_events WHERE application_id = $1 AND action = 'cancelada'`, [a.id]);
    assert.equal(rows[0].n, 1);
  });

  it('equipe não consegue decidir sobre candidatura cancelada', async () => {
    const a = await seed({ discordId: '400000003', discordUsername: 'race.three', robloxId: '777777' });
    await cancel(a.protocol, a.cookie);
    const admin = await adminCookie({ level: 'moderador', discordId: '400000091' });
    assert.equal((await call(base, 'POST', `/api/admin/applications/${a.id}/approve`, { cookie: admin, body: {} })).status, 409);
    assert.equal((await call(base, 'POST', `/api/admin/applications/${a.id}/interview`, {
      cookie: admin, body: { action: 'agendar', scheduledAt: new Date(Date.now() + 86400000).toISOString() },
    })).status, 409);
  });
});

describe('painel do candidato após cancelamento', () => {
  it('mostra a candidatura como cancelada, sem motivo e sem prazo', async () => {
    const a = await seed();
    await cancel(a.protocol, a.cookie);
    const r = await call(base, 'GET', '/api/candidate/applications', { cookie: a.cookie });
    const item = r.json.applications[0];
    assert.equal(item.status, 'cancelada');
    assert.equal(item.motivo_reprovacao, null);
    assert.equal(item.nova_tentativa_em, null);
  });
});
