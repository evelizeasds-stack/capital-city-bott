const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const support = require('./support');
const { db, payload, resetDb, candidateCookie, startApp, call, newKey } = support;
const { validateApplication } = require('../src/whitelist/validate');
const { PROTOCOL_PATTERN } = require('../src/whitelist/protocol');
const { consumeRateLimit, ipBucket } = require('../src/whitelist/ratelimit');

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

const submit = (body, opts = {}) =>
  call(base, 'POST', '/api/whitelist/applications', {
    cookie: opts.cookie,
    body,
    headers: { 'Idempotency-Key': opts.key ?? newKey(), ...(opts.headers || {}) },
  });

const countRows = async () => (await db.query('SELECT COUNT(*)::int AS n FROM whitelist_applications')).rows[0].n;

describe('validação no servidor (sem banco)', () => {
  it('aceita uma candidatura completa e válida', () => {
    assert.equal(validateApplication(payload()).ok, true);
  });
  it('recusa idade abaixo de 14', () => {
    const r = validateApplication(payload({ age: 13 }));
    assert.equal(r.ok, false);
    assert.ok(r.errors.age);
  });
  it('recusa resposta obrigatória faltando', () => {
    const p = payload();
    delete p.answers.scenario_loss;
    assert.ok(validateApplication(p).errors.scenario_loss);
  });
  it('recusa campo desconhecido dentro de answers', () => {
    assert.ok(validateApplication(payload({ campo_estranho: 'x' })).errors.campo_estranho);
  });
  it('recusa campo desconhecido no nível principal', () => {
    assert.ok(validateApplication({ ...payload(), extra: 1 }).errors.extra);
  });
  it('recusa campos principais que não batem com as respostas', () => {
    assert.ok(validateApplication(payload({}, { full_name: 'Outro Nome' })).errors.full_name);
  });
  it('recusa opção de lista inexistente', () => {
    assert.ok(validateApplication(payload({ timezone: 'Marte' })).errors.timezone);
  });
  it('recusa aceite obrigatório não marcado', () => {
    assert.ok(validateApplication(payload({ accept_voice_interview: false })).errors.accept_voice_interview);
  });
  it('recusa caractere de controle nulo', () => {
    assert.ok(validateApplication(payload({ full_name: 'Teste\u0000Silva' })).errors.full_name);
  });
  it('recusa ID do Roblox com letras', () => {
    assert.ok(validateApplication(payload({ roblox_id: 'abc' })).errors.roblox_id);
  });
  it('aceita campos opcionais vazios', () => {
    assert.equal(validateApplication(payload({ rp_servers: '', comments: '' })).ok, true);
  });
  it('recusa corpo sem answers e corpo que não é objeto', () => {
    assert.ok(validateApplication({ full_name: 'x' }).errors.answers);
    assert.equal(validateApplication(null).ok, false);
    assert.equal(validateApplication([]).ok, false);
  });
});

describe('migrations 002 e 003', () => {
  it('tabela de candidaturas tem as colunas de operação', async () => {
    const { rows } = await db.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'whitelist_applications'`);
    const cols = rows.map((r) => r.column_name);
    for (const c of ['protocol', 'status', 'discord_user_id', 'idempotency_key', 'request_hash', 'decided_at',
      'rejection_reason', 'reject_until', 'interview_status', 'interview_scheduled_at', 'interview_reschedules',
      'interview_result', 'access_status', 'access_changed_by']) {
      assert.ok(cols.includes(c), `coluna ausente: ${c}`);
    }
  });
  it('tabelas novas existem', async () => {
    const { rows } = await db.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`);
    const names = rows.map((r) => r.table_name);
    for (const t of ['auth_sessions', 'application_events', 'application_notes', 'audit_log', 'rate_limit_hits', 'notifications']) {
      assert.ok(names.includes(t), `tabela ausente: ${t}`);
    }
  });
  it('banco recusa status, idade e situação de acesso fora das listas', async () => {
    await assert.rejects(db.query(`INSERT INTO whitelist_applications (protocol, status, full_name, age, character_name, roblox_id, discord_username, answers)
      VALUES ('CC-2026-TESTE1', 'invalido', 'x', 20, 'x', '1', 'x', '{}')`), (e) => e.code === '23514');
    await assert.rejects(db.query(`INSERT INTO whitelist_applications (protocol, full_name, age, character_name, roblox_id, discord_username, answers)
      VALUES ('CC-2026-TESTE2', 'x', 10, 'x', '1', 'x', '{}')`), (e) => e.code === '23514');
    await assert.rejects(db.query(`INSERT INTO whitelist_applications (protocol, full_name, age, character_name, roblox_id, discord_username, answers, access_status)
      VALUES ('CC-2026-TESTE3', 'x', 20, 'x', '1', 'x', '{}', 'liberado_sem_regra')`), (e) => e.code === '23514');
  });
  it('rodar as migrations de novo não duplica registros', async () => {
    await runMigrations_();
    const { rows } = await db.query(`SELECT COUNT(*)::int AS n FROM schema_migrations WHERE id IN ('002_whitelist_applications', '003_whitelist_operations')`);
    assert.equal(rows[0].n, 2);
  });
});

function runMigrations_() {
  return require('../src/database/migrate').runMigrations();
}

describe('GET /health', () => {
  it('responde 200 com o banco disponível', async () => {
    const r = await call(base, 'GET', '/health');
    assert.equal(r.status, 200);
    assert.equal(r.json.database, 'ok');
  });
});

describe('POST /api/whitelist/applications: envio', () => {
  it('registra uma candidatura válida e devolve protocolo', async () => {
    const r = await submit(payload(), { cookie: await candidateCookie() });
    assert.equal(r.status, 201);
    assert.match(r.json.protocol, PROTOCOL_PATTERN);
    assert.deepEqual(Object.keys(r.json).sort(), ['ok', 'protocol', 'replayed']);
    assert.equal(r.json.replayed, false);
  });

  it('grava o vínculo, status em análise, entrevista e acesso iniciais', async () => {
    const r = await submit(payload(), { cookie: await candidateCookie({ discordId: '555001' }) });
    const { rows } = await db.query(
      `SELECT status, discord_user_id, interview_status, access_status, roblox_verified, discord_verified, answers
         FROM whitelist_applications WHERE protocol = $1`, [r.json.protocol]);
    assert.equal(rows[0].status, 'em_analise');
    assert.equal(rows[0].discord_user_id, '555001');
    assert.equal(rows[0].interview_status, 'nao_agendada');
    assert.equal(rows[0].access_status, 'nao_liberado');
    assert.equal(rows[0].roblox_verified, false);
    assert.equal(rows[0].discord_verified, false);
    assert.equal(rows[0].answers.roblox_id, '123456');
    const ev = await db.query(`SELECT action, visibility FROM application_events WHERE actor_discord_id = '555001'`);
    assert.deepEqual(ev.rows.map((e) => e.action), ['enviada']);
  });

  it('não expõe respostas nem o token do bot', async () => {
    const r = await submit(payload(), { cookie: await candidateCookie() });
    const text = JSON.stringify(r.json);
    assert.ok(!text.includes('Teste Silva'));
    assert.ok(!text.includes(process.env.BOT_API_TOKEN));
  });

  it('bloqueia segunda candidatura pendente com o mesmo Roblox', async () => {
    assert.equal((await submit(payload(), { cookie: await candidateCookie({ discordId: '1' }) })).status, 201);
    const r = await submit(payload({ discord_username: 'outro.nome' }), { cookie: await candidateCookie({ discordId: '2', discordUsername: 'outro.nome' }) });
    assert.equal(r.status, 409);
    assert.equal(await countRows(), 1);
  });

  it('bloqueia segunda candidatura pendente com o mesmo Discord', async () => {
    assert.equal((await submit(payload(), { cookie: await candidateCookie({ discordId: '3' }) })).status, 201);
    const r = await submit(payload({ roblox_id: '777777' }), { cookie: await candidateCookie({ robloxId: '777777', discordId: '4' }) });
    assert.equal(r.status, 409);
    assert.equal(await countRows(), 1);
  });

  it('repetir a mesma chave com os mesmos dados devolve o mesmo protocolo (idempotência)', async () => {
    const cookie = await candidateCookie();
    const key = newKey();
    const first = await submit(payload(), { cookie, key });
    const again = await submit(payload(), { cookie, key });
    assert.equal(first.status, 201);
    assert.equal(again.status, 200);
    assert.equal(again.json.replayed, true);
    assert.equal(again.json.protocol, first.json.protocol);
    assert.equal(await countRows(), 1);
  });

  it('a mesma chave com dados diferentes é recusada', async () => {
    const cookie = await candidateCookie();
    const key = newKey();
    assert.equal((await submit(payload(), { cookie, key })).status, 201);
    const r = await submit(payload({ comments: 'outro texto' }), { cookie, key });
    assert.equal(r.status, 409);
    assert.equal(await countRows(), 1);
  });

  it('exige sessão de candidato', async () => {
    const r = await submit(payload());
    assert.equal(r.status, 401);
    assert.equal(await countRows(), 0);
  });

  it('exige Roblox e Discord vinculados na sessão', async () => {
    const r = await submit(payload(), { cookie: await candidateCookie({ withIdentity: false }) });
    assert.equal(r.status, 403);
    assert.equal(await countRows(), 0);
  });

  it('exige cabeçalho Idempotency-Key válido', async () => {
    const cookie = await candidateCookie();
    const missing = await call(base, 'POST', '/api/whitelist/applications', { cookie, body: payload() });
    assert.equal(missing.status, 400);
    const short = await submit(payload(), { cookie, key: 'curta' });
    assert.equal(short.status, 400);
    assert.equal(await countRows(), 0);
  });

  it('recusa Roblox diferente do vinculado à sessão', async () => {
    const r = await submit(payload(), { cookie: await candidateCookie({ robloxId: '999999' }) });
    assert.equal(r.status, 403);
    assert.equal(await countRows(), 0);
  });

  it('recusa Discord diferente do vinculado à sessão', async () => {
    const r = await submit(payload(), { cookie: await candidateCookie({ discordUsername: 'outra.pessoa' }) });
    assert.equal(r.status, 403);
    assert.equal(await countRows(), 0);
  });

  it('bloqueia novo envio por 48 horas após reprovação', async () => {
    const cookie = await candidateCookie({ discordId: '70001' });
    const first = await submit(payload(), { cookie });
    await db.query(`UPDATE whitelist_applications SET status = 'reprovada', reject_until = NOW() + INTERVAL '2 days' WHERE protocol = $1`, [first.json.protocol]);
    const r = await submit(payload(), { cookie });
    assert.equal(r.status, 409);
    assert.match(r.json.error, /disponível a partir de/);
  });

  it('libera novo envio depois de 48 horas', async () => {
    const cookie = await candidateCookie({ discordId: '70002' });
    const first = await submit(payload(), { cookie });
    await db.query(`UPDATE whitelist_applications SET status = 'reprovada', reject_until = NOW() - INTERVAL '1 minute' WHERE protocol = $1`, [first.json.protocol]);
    assert.equal((await submit(payload(), { cookie })).status, 201);
  });

  it('gera protocolos únicos com envios simultâneos', async () => {
    const results = await Promise.all(Array.from({ length: 15 }, async (_, i) => {
      const cookie = await candidateCookie({ robloxId: `10000${i}`, discordUsername: `user.${i}`, discordId: `60${i}` });
      return submit(payload({ roblox_id: `10000${i}`, discord_username: `user.${i}` }), { cookie });
    }));
    assert.ok(results.every((r) => r.status === 201));
    assert.equal(new Set(results.map((r) => r.json.protocol)).size, 15);
    assert.equal(await countRows(), 15);
  });

  it('recusa dados inválidos com 400 e não grava nada', async () => {
    const r = await submit(payload({ age: 10 }), { cookie: await candidateCookie() });
    assert.equal(r.status, 400);
    assert.ok(r.json.fields.age);
    assert.equal(await countRows(), 0);
  });

  it('recusa campos principais que não batem com as respostas', async () => {
    const r = await submit(payload({}, { roblox_id: '999999' }), { cookie: await candidateCookie() });
    assert.equal(r.status, 400);
    assert.equal(await countRows(), 0);
  });

  it('recusa envio que não é JSON com 415', async () => {
    const r = await call(base, 'POST', '/api/whitelist/applications', {
      cookie: await candidateCookie(), raw: JSON.stringify(payload()), contentType: 'text/plain', headers: { 'Idempotency-Key': newKey() },
    });
    assert.equal(r.status, 415);
    assert.equal(await countRows(), 0);
  });

  it('recusa corpo acima de 50 KB com 413', async () => {
    const r = await submit(payload({ comments: 'a'.repeat(60000) }), { cookie: await candidateCookie() });
    assert.equal(r.status, 413);
    assert.equal(await countRows(), 0);
  });
});

describe('limite de requisições no banco', () => {
  it('bloqueia depois do limite na janela', async () => {
    const id = ipBucket('10.0.0.1');
    const results = [];
    for (let i = 0; i < 3; i += 1) results.push((await consumeRateLimit('teste', id, 2, 60000)).allowed);
    assert.deepEqual(results, [true, true, false]);
  });
});

// Deve ser o último: fecha o pool do banco.
describe('falha de banco', () => {
  it('responde 503 quando o banco está indisponível, sem vazar detalhes', async () => {
    const cookie = await candidateCookie();
    await db.close();
    const r = await submit(payload(), { cookie });
    assert.equal(r.status, 503);
    assert.ok(!JSON.stringify(r.json).includes('ECONN'));
  });
});
