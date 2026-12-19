const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const support = require('./support');
const { db, payload, resetDb, candidateCookie, adminCookie, startApp, call, newKey } = support;
const staff = require('../src/auth/staff');

let app;
let base;
const OWNER = '100000001';
const SUPER = '100000002';
const MOD = '100000003';
const OTHER = '100000004';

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

const owner = () => adminCookie({ level: 'proprietario', discordId: OWNER });
const superior = () => adminCookie({ level: 'superior', discordId: SUPER });
const moderator = () => adminCookie({ level: 'moderador', discordId: MOD });

async function auditRows(action) {
  const { rows } = await db.query('SELECT actor_discord_id, action, target_id, detail FROM audit_log WHERE action = $1 ORDER BY id', [action]);
  return rows;
}

describe('nível proprietário: exclusividade na gestão de cargos', () => {
  it('proprietário lista a equipe e concede moderador e superior', async () => {
    const cookie = await owner();
    const list = await call(base, 'GET', '/api/admin/staff', { cookie });
    assert.equal(list.status, 200);
    assert.equal(list.json.data.items.length, 1);
    const grant = await call(base, 'POST', '/api/admin/staff', { cookie, body: { discordUserId: OTHER, level: 'superior' } });
    assert.equal(grant.status, 201);
    assert.equal(grant.json.data.level, 'superior');
  });

  it('proprietário não pode conceder o próprio nível proprietário pela API', async () => {
    const r = await call(base, 'POST', '/api/admin/staff', { cookie: await owner(), body: { discordUserId: OTHER, level: 'proprietario' } });
    assert.equal(r.status, 400);
  });

  it('identificador do Discord inválido é recusado', async () => {
    const r = await call(base, 'POST', '/api/admin/staff', { cookie: await owner(), body: { discordUserId: 'abc', level: 'moderador' } });
    assert.equal(r.status, 400);
  });

  it('superior não consegue listar, conceder nem remover cargos (403)', async () => {
    const cookie = await superior();
    assert.equal((await call(base, 'GET', '/api/admin/staff', { cookie })).status, 403);
    assert.equal((await call(base, 'POST', '/api/admin/staff', { cookie, body: { discordUserId: OTHER, level: 'moderador' } })).status, 403);
    assert.equal((await call(base, 'DELETE', `/api/admin/staff/${MOD}`, { cookie })).status, 403);
  });

  it('superior não consegue se promover a proprietário nem alterar a própria hierarquia', async () => {
    const cookie = await superior();
    const r = await call(base, 'POST', '/api/admin/staff', { cookie, body: { discordUserId: SUPER, level: 'proprietario' } });
    assert.equal(r.status, 403);
    const { rows } = await db.query('SELECT level FROM staff_members WHERE discord_user_id = $1', [SUPER]);
    assert.equal(rows[0].level, 'superior');
  });

  it('moderador não consegue gerenciar cargos (403)', async () => {
    const cookie = await moderator();
    assert.equal((await call(base, 'GET', '/api/admin/staff', { cookie })).status, 403);
    assert.equal((await call(base, 'POST', '/api/admin/staff', { cookie, body: { discordUserId: OTHER, level: 'moderador' } })).status, 403);
  });

  it('proprietário não é alterado nem removido por nenhuma ação de cargo', async () => {
    const cookie = await owner();
    const self = await call(base, 'POST', '/api/admin/staff', { cookie, body: { discordUserId: OWNER, level: 'moderador' } });
    assert.equal(self.status, 403);
    const del = await call(base, 'DELETE', `/api/admin/staff/${OWNER}`, { cookie });
    assert.equal(del.status, 403);
    const { rows } = await db.query('SELECT level FROM staff_members WHERE discord_user_id = $1', [OWNER]);
    assert.equal(rows[0].level, 'proprietario');
  });

  it('só pode existir um proprietário (índice único no banco)', async () => {
    await owner();
    await assert.rejects(
      db.query(`INSERT INTO staff_members (discord_user_id, level, granted_by) VALUES ('100000099', 'proprietario', 'teste')`),
      (e) => e.code === '23505'
    );
  });

  it('bootstrap do proprietário não substitui um proprietário existente', async () => {
    const first = await staff.bootstrapOwner(OWNER);
    const second = await staff.bootstrapOwner(OTHER);
    assert.equal(first.created, true);
    assert.equal(second.created, false);
    assert.equal(second.owner, OWNER);
  });

  it('bootstrap concorrente cria um único proprietário', async () => {
    const results = await Promise.all([staff.bootstrapOwner(OWNER), staff.bootstrapOwner(OTHER), staff.bootstrapOwner(OWNER)]);
    assert.equal(results.filter((r) => r.created).length, 1);
    const { rows } = await db.query(`SELECT COUNT(*)::int AS n FROM staff_members WHERE level = 'proprietario'`);
    assert.equal(rows[0].n, 1);
  });
});

describe('efeito imediato de rebaixamento e remoção', () => {
  it('rebaixar um superior para moderador retira a permissão de liberar acesso na mesma sessão', async () => {
    const candidate = await candidateCookie({ discordId: '100000050' });
    const created = await call(base, 'POST', '/api/whitelist/applications', {
      cookie: candidate, body: payload(), headers: { 'Idempotency-Key': newKey() },
    });
    assert.equal(created.status, 201);
    const { rows } = await db.query('SELECT id FROM whitelist_applications WHERE protocol = $1', [created.json.protocol]);
    const appId = rows[0].id;
    const ownerCookie = await owner();
    const superCookie = await superior();
    await call(base, 'POST', `/api/admin/applications/${appId}/approve`, { cookie: await moderator(), body: {} });

    assert.equal((await call(base, 'POST', `/api/admin/applications/${appId}/access/release`, { cookie: superCookie, body: {} })).status, 200,
      'antes do rebaixamento, o superior libera o acesso');
    await call(base, 'POST', '/api/admin/staff', { cookie: ownerCookie, body: { discordUserId: SUPER, level: 'moderador' } });
    const after = await call(base, 'POST', `/api/admin/applications/${appId}/access/revoke`, { cookie: superCookie, body: { reason: 'Motivo de teste' } });
    assert.equal(after.status, 403, 'a mesma sessão, já rebaixada, não revoga mais o acesso');
  });

  it('remover um cargo invalida a sessão de administrador imediatamente', async () => {
    const ownerCookie = await owner();
    const modCookie = await moderator();
    assert.equal((await call(base, 'GET', '/api/admin/applications', { cookie: modCookie })).status, 200);
    await call(base, 'DELETE', `/api/admin/staff/${MOD}`, { cookie: ownerCookie });
    assert.equal((await call(base, 'GET', '/api/admin/applications', { cookie: modCookie })).status, 401);
  });
});

describe('auditoria da gestão de cargos', () => {
  it('registra concessão, alteração e remoção com responsável e níveis', async () => {
    const cookie = await owner();
    await call(base, 'POST', '/api/admin/staff', { cookie, body: { discordUserId: OTHER, level: 'moderador' } });
    await call(base, 'POST', '/api/admin/staff', { cookie, body: { discordUserId: OTHER, level: 'superior' } });
    await call(base, 'DELETE', `/api/admin/staff/${OTHER}`, { cookie });

    const granted = await auditRows('conceder_cargo');
    assert.equal(granted[0].actor_discord_id, OWNER);
    assert.equal(granted[0].detail.nivel_novo, 'moderador');

    const changed = await auditRows('alterar_cargo');
    assert.equal(changed[0].detail.nivel_anterior, 'moderador');
    assert.equal(changed[0].detail.nivel_novo, 'superior');

    const removed = await auditRows('remover_cargo');
    assert.equal(removed[0].detail.nivel_removido, 'superior');
    assert.equal(removed[0].target_id, OTHER);
  });

  it('concessões simultâneas ao mesmo alvo deixam um único cargo consistente', async () => {
    const cookie = await owner();
    const results = await Promise.all([
      call(base, 'POST', '/api/admin/staff', { cookie, body: { discordUserId: OTHER, level: 'moderador' } }),
      call(base, 'POST', '/api/admin/staff', { cookie, body: { discordUserId: OTHER, level: 'superior' } }),
    ]);
    assert.ok(results.every((r) => r.status === 201 || r.status === 200));
    const { rows } = await db.query('SELECT COUNT(*)::int AS n FROM staff_members WHERE discord_user_id = $1', [OTHER]);
    assert.equal(rows[0].n, 1);
  });
});

describe('isolamento entre candidatos com permissões de equipe', () => {
  it('um membro da equipe com sessão de candidato não acessa o painel administrativo', async () => {
    const cookieCandidate = await candidateCookie({ discordId: OTHER });
    assert.equal((await call(base, 'GET', '/api/admin/applications', { cookie: cookieCandidate })).status, 401);
  });
});

describe('cargos e sessões de administrador: encerramento', () => {
  it('logout invalida a sessão no servidor, mesmo com o cookie antigo', async () => {
    const cookie = await moderator();
    assert.equal((await call(base, 'GET', '/api/me', { cookie })).status, 200);
    const out = await call(base, 'POST', '/api/auth/logout', { cookie, body: {} });
    assert.equal(out.status, 200);
    assert.equal((await call(base, 'GET', '/api/me', { cookie })).status, 401);
  });
});
