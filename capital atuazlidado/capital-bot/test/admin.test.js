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

// Cria uma candidatura real pelo fluxo de envio e devolve id, protocolo e a sessão do candidato.
async function seedApplication({ robloxId = '123456', discordUsername = 'teste.user', discordId = '900100', fullName } = {}) {
  const cookie = await candidateCookie({ robloxId, discordUsername, discordId });
  const body = payload({ roblox_id: robloxId, discord_username: discordUsername, ...(fullName ? { full_name: fullName } : {}) });
  const r = await call(base, 'POST', '/api/whitelist/applications', {
    cookie, body, headers: { 'Idempotency-Key': newKey() },
  });
  assert.equal(r.status, 201, `falha ao criar candidatura de teste: ${JSON.stringify(r.json)}`);
  const { rows } = await db.query('SELECT id FROM whitelist_applications WHERE protocol = $1', [r.json.protocol]);
  return { id: rows[0].id, protocol: r.json.protocol, cookie };
}

const admin = (level, discordId) => adminCookie({ level, discordId });

describe('acesso às rotas administrativas', () => {
  it('sem sessão de administrador retorna 401', async () => {
    const r = await call(base, 'GET', '/api/admin/applications');
    assert.equal(r.status, 401);
  });

  it('sessão de candidato não abre o painel administrativo', async () => {
    const r = await call(base, 'GET', '/api/admin/applications', { cookie: await candidateCookie() });
    assert.equal(r.status, 401);
  });

  it('cabeçalho enviado pelo navegador não concede nível superior', async () => {
    const { id } = await seedApplication();
    const cookie = await admin('moderador', '800010');
    const r = await call(base, 'POST', `/api/admin/applications/${id}/access/release`, {
      cookie, headers: { 'X-Admin-Level': 'superior', 'X-Role': 'superior' }, body: {},
    });
    assert.equal(r.status, 403);
  });
});

describe('listagem e consulta', () => {
  it('lista candidaturas com total e aceita busca e filtro', async () => {
    await seedApplication({ discordId: '1', robloxId: '111111', discordUsername: 'alpha.one', fullName: 'Ana Alpha' });
    await seedApplication({ discordId: '2', robloxId: '222222', discordUsername: 'beta.two', fullName: 'Bruno Beta' });
    const cookie = await admin('moderador');
    const all = await call(base, 'GET', '/api/admin/applications', { cookie });
    assert.equal(all.status, 200);
    assert.equal(all.json.data.total, 2);
    const search = await call(base, 'GET', '/api/admin/applications?q=Bruno', { cookie });
    assert.equal(search.json.data.total, 1);
    const filter = await call(base, 'GET', '/api/admin/applications?status=aprovada', { cookie });
    assert.equal(filter.json.data.total, 0);
  });

  it('tratamento de busca: caractere % não vira coringa', async () => {
    await seedApplication();
    const r = await call(base, 'GET', '/api/admin/applications?q=%25', { cookie: await admin('moderador') });
    assert.equal(r.json.data.total, 0);
  });

  it('filtro com valor inválido retorna 400', async () => {
    const r = await call(base, 'GET', '/api/admin/applications?status=qualquer', { cookie: await admin('moderador') });
    assert.equal(r.status, 400);
  });

  it('detalhe inexistente retorna 404 e identificador inválido retorna 400', async () => {
    const cookie = await admin('moderador');
    assert.equal((await call(base, 'GET', '/api/admin/applications/999999', { cookie })).status, 404);
    assert.equal((await call(base, 'GET', '/api/admin/applications/abc', { cookie })).status, 400);
  });

  it('dashboard e auditoria respondem com dados reais', async () => {
    const { id } = await seedApplication();
    const cookie = await admin('moderador');
    await call(base, 'POST', `/api/admin/applications/${id}/approve`, { cookie, body: {} });
    const dash = await call(base, 'GET', '/api/admin/dashboard', { cookie });
    assert.equal(dash.json.data.totals.total, 1);
    assert.equal(dash.json.data.totals.aprovadas, 1);
    const audit = await call(base, 'GET', '/api/admin/audit', { cookie });
    assert.ok(audit.json.data.items.some((i) => i.action === 'aprovar_candidatura'));
  });
});

describe('aprovação e reprovação', () => {
  it('aprova candidatura em análise, registra responsável e auditoria', async () => {
    const { id } = await seedApplication();
    const cookie = await admin('moderador', '800020');
    const r = await call(base, 'POST', `/api/admin/applications/${id}/approve`, { cookie, body: {} });
    assert.equal(r.status, 200);
    assert.equal(r.json.data.status, 'aprovada');
    const { rows } = await db.query('SELECT status, decided_by, access_status FROM whitelist_applications WHERE id = $1', [id]);
    assert.equal(rows[0].decided_by, '800020');
    assert.equal(rows[0].access_status, 'nao_liberado', 'aprovar não libera acesso automaticamente');
    const audit = await db.query(`SELECT actor_discord_id FROM audit_log WHERE action = 'aprovar_candidatura'`);
    assert.equal(audit.rows[0].actor_discord_id, '800020');
    const notif = await db.query(`SELECT status FROM notifications WHERE application_id = $1 AND kind = 'decisao'`, [id]);
    assert.equal(notif.rows[0].status, 'pendente');
  });

  it('não aprova duas vezes', async () => {
    const { id } = await seedApplication();
    const cookie = await admin('moderador');
    await call(base, 'POST', `/api/admin/applications/${id}/approve`, { cookie, body: {} });
    const again = await call(base, 'POST', `/api/admin/applications/${id}/approve`, { cookie, body: {} });
    assert.equal(again.status, 409);
  });

  it('aprovações simultâneas: só uma tem efeito', async () => {
    const { id } = await seedApplication();
    const cookie = await admin('moderador');
    const results = await Promise.all([
      call(base, 'POST', `/api/admin/applications/${id}/approve`, { cookie, body: {} }),
      call(base, 'POST', `/api/admin/applications/${id}/approve`, { cookie, body: {} }),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  });

  it('reprovação exige motivo', async () => {
    const { id } = await seedApplication();
    const cookie = await admin('moderador');
    const r = await call(base, 'POST', `/api/admin/applications/${id}/reject`, { cookie, body: { reason: '' } });
    assert.equal(r.status, 400);
    const { rows } = await db.query('SELECT status FROM whitelist_applications WHERE id = $1', [id]);
    assert.equal(rows[0].status, 'em_analise');
  });

  it('reprovação registra motivo, bloqueia 48 horas e aparece ao candidato', async () => {
    const { id, cookie: candidate } = await seedApplication();
    const cookie = await admin('moderador');
    const r = await call(base, 'POST', `/api/admin/applications/${id}/reject`, { cookie, body: { reason: 'Documentação incompleta' } });
    assert.equal(r.status, 200);
    const hours = (new Date(r.json.data.reject_until).getTime() - Date.now()) / 3600000;
    assert.ok(hours > 47.9 && hours <= 48.01, `janela de 48h esperada, obtida ${hours.toFixed(2)}h`);

    const mine = await call(base, 'GET', '/api/candidate/applications', { cookie: candidate });
    assert.equal(mine.json.applications[0].motivo_reprovacao, 'Documentação incompleta');
    assert.ok(mine.json.applications[0].nova_tentativa_em);

    const again = await call(base, 'POST', `/api/admin/applications/${id}/reject`, { cookie, body: { reason: 'Outra vez' } });
    assert.equal(again.status, 409);
  });
});

describe('observações internas', () => {
  it('adiciona observação, que não aparece no painel do candidato', async () => {
    const { id, cookie: candidate } = await seedApplication();
    const cookie = await admin('moderador', '800030');
    const empty = await call(base, 'POST', `/api/admin/applications/${id}/notes`, { cookie, body: { body: '   ' } });
    assert.equal(empty.status, 400);
    const ok = await call(base, 'POST', `/api/admin/applications/${id}/notes`, { cookie, body: { body: 'Candidato respondeu bem à entrevista prévia' } });
    assert.equal(ok.status, 201);
    const detail = await call(base, 'GET', `/api/admin/applications/${id}`, { cookie });
    assert.equal(detail.json.data.notes.length, 1);
    const mine = await call(base, 'GET', '/api/candidate/applications', { cookie: candidate });
    assert.ok(!JSON.stringify(mine.json).includes('entrevista prévia'));
    const audit = await db.query(`SELECT detail FROM audit_log WHERE action = 'adicionar_observacao'`);
    assert.ok(!JSON.stringify(audit.rows[0].detail).includes('entrevista prévia'), 'auditoria não guarda o texto da observação');
  });
});

describe('entrevista', () => {
  it('segue o fluxo agendar, ausência, reagendar uma vez e realizar', async () => {
    const { id } = await seedApplication();
    const cookie = await admin('moderador');
    const url = `/api/admin/applications/${id}/interview`;
    const future = new Date(Date.now() + 86400000).toISOString();
    const past = new Date(Date.now() - 86400000).toISOString();

    assert.equal((await call(base, 'POST', url, { cookie, body: { action: 'realizada' } })).status, 409);
    assert.equal((await call(base, 'POST', url, { cookie, body: { action: 'agendar', scheduledAt: past } })).status, 400);

    const scheduled = await call(base, 'POST', url, { cookie, body: { action: 'agendar', scheduledAt: future } });
    assert.equal(scheduled.json.data.interview_status, 'agendada');
    assert.equal((await call(base, 'POST', url, { cookie, body: { action: 'agendar', scheduledAt: future } })).status, 409);

    assert.equal((await call(base, 'POST', url, { cookie, body: { action: 'ausencia' } })).json.data.interview_status, 'ausente');
    const rescheduled = await call(base, 'POST', url, { cookie, body: { action: 'reagendar', scheduledAt: future } });
    assert.equal(rescheduled.json.data.interview_status, 'agendada');
    assert.equal(rescheduled.json.data.interview_reschedules, 1);

    assert.equal((await call(base, 'POST', url, { cookie, body: { action: 'ausencia' } })).json.data.interview_status, 'ausente');
    const second = await call(base, 'POST', url, { cookie, body: { action: 'reagendar', scheduledAt: future } });
    assert.equal(second.status, 409, 'só é permitido um reagendamento');

    const { rows } = await db.query('SELECT interview_reschedules FROM whitelist_applications WHERE id = $1', [id]);
    assert.equal(rows[0].interview_reschedules, 1);
  });

  it('registra resultado da entrevista realizada e rejeita resultado inválido', async () => {
    const { id } = await seedApplication();
    const cookie = await admin('moderador');
    const url = `/api/admin/applications/${id}/interview`;
    const future = new Date(Date.now() + 86400000).toISOString();
    await call(base, 'POST', url, { cookie, body: { action: 'agendar', scheduledAt: future } });
    assert.equal((await call(base, 'POST', url, { cookie, body: { action: 'realizada', result: 'talvez' } })).status, 400);
    const done = await call(base, 'POST', url, { cookie, body: { action: 'realizada', result: 'aprovado' } });
    assert.equal(done.json.data.interview_status, 'realizada');
    assert.equal(done.json.data.interview_result, 'aprovado');
  });

  it('não altera entrevista depois da decisão', async () => {
    const { id } = await seedApplication();
    const cookie = await admin('moderador');
    await call(base, 'POST', `/api/admin/applications/${id}/approve`, { cookie, body: {} });
    const future = new Date(Date.now() + 86400000).toISOString();
    const r = await call(base, 'POST', `/api/admin/applications/${id}/interview`, { cookie, body: { action: 'agendar', scheduledAt: future } });
    assert.equal(r.status, 409);
  });
});

describe('liberação e revogação de acesso', () => {
  it('moderador não libera acesso; superior libera somente após aprovação', async () => {
    const { id } = await seedApplication();
    const moderator = await admin('moderador', '800040');
    const superior = await admin('superior', '800041');
    const release = `/api/admin/applications/${id}/access/release`;

    assert.equal((await call(base, 'POST', release, { cookie: moderator, body: {} })).status, 403);
    assert.equal((await call(base, 'POST', release, { cookie: superior, body: {} })).status, 409, 'não aprovada');

    await call(base, 'POST', `/api/admin/applications/${id}/approve`, { cookie: moderator, body: {} });
    const ok = await call(base, 'POST', release, { cookie: superior, body: {} });
    assert.equal(ok.json.data.access_status, 'liberado');
    assert.equal((await call(base, 'POST', release, { cookie: superior, body: {} })).status, 409);

    const { rows } = await db.query('SELECT access_changed_by FROM whitelist_applications WHERE id = $1', [id]);
    assert.equal(rows[0].access_changed_by, '800041');
    const ev = await db.query(`SELECT from_value, to_value FROM application_events WHERE action = 'acesso_liberado'`);
    assert.deepEqual(ev.rows[0], { from_value: 'nao_liberado', to_value: 'liberado' });
  });

  it('revogação exige motivo e só vale para acesso liberado', async () => {
    const { id } = await seedApplication();
    const moderator = await admin('moderador');
    const superior = await admin('superior', '800050');
    const revoke = `/api/admin/applications/${id}/access/revoke`;
    assert.equal((await call(base, 'POST', revoke, { cookie: superior, body: { reason: 'Motivo válido' } })).status, 409);

    await call(base, 'POST', `/api/admin/applications/${id}/approve`, { cookie: moderator, body: {} });
    await call(base, 'POST', `/api/admin/applications/${id}/access/release`, { cookie: superior, body: {} });
    assert.equal((await call(base, 'POST', revoke, { cookie: superior, body: {} })).status, 400);
    const done = await call(base, 'POST', revoke, { cookie: superior, body: { reason: 'Comportamento fora das regras' } });
    assert.equal(done.json.data.access_status, 'revogado');
    const audit = await db.query(`SELECT detail FROM audit_log WHERE action = 'revogar_acesso'`);
    assert.equal(audit.rows[0].detail.motivo, 'Comportamento fora das regras');
  });
});

describe('isolamento entre candidatos', () => {
  it('cada candidato vê somente as próprias candidaturas', async () => {
    const a = await seedApplication({ discordId: '7001', robloxId: '111111', discordUsername: 'alpha.one' });
    const b = await seedApplication({ discordId: '7002', robloxId: '222222', discordUsername: 'beta.two' });
    const mineA = await call(base, 'GET', '/api/candidate/applications', { cookie: a.cookie });
    const mineB = await call(base, 'GET', '/api/candidate/applications', { cookie: b.cookie });
    assert.deepEqual(mineA.json.applications.map((x) => x.protocolo), [a.protocol]);
    assert.deepEqual(mineB.json.applications.map((x) => x.protocolo), [b.protocol]);
    assert.ok(!JSON.stringify(mineA.json).includes(b.protocol));
  });

  it('painel do candidato não expõe identificadores internos nem respostas completas', async () => {
    const a = await seedApplication();
    const r = await call(base, 'GET', '/api/candidate/applications', { cookie: a.cookie });
    const text = JSON.stringify(r.json);
    assert.ok(!text.includes('discord_user_id'));
    assert.ok(!text.includes('answers'));
    assert.ok(!text.includes('"answers"'), 'respostas completas não aparecem no painel');
    assert.ok(!text.includes('scenario_police'), 'perguntas e respostas não aparecem no painel');
  });

  it('sem sessão, o painel do candidato retorna 401', async () => {
    assert.equal((await call(base, 'GET', '/api/candidate/applications')).status, 401);
  });
});

describe('falha de comunicação com o Discord', () => {
  it('a decisão continua salva mesmo com a notificação pendente ou falha', async () => {
    const { id } = await seedApplication();
    const cookie = await admin('moderador');
    await call(base, 'POST', `/api/admin/applications/${id}/approve`, { cookie, body: {} });
    await db.query(`UPDATE notifications SET status = 'falhou', attempts = 1, last_error = 'indisponível' WHERE application_id = $1`, [id]);
    const { rows } = await db.query('SELECT status FROM whitelist_applications WHERE id = $1', [id]);
    assert.equal(rows[0].status, 'aprovada');
  });
});
