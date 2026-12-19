const { getPool, query } = require('../database');
const { DomainError } = require('./errors');
const { STATUS, INTERVIEW, ACCESS, REJECTION_COOLDOWN_MS, RESCHEDULE_LIMIT } = require('./rules');

const DETAIL_COLUMNS = `id, protocol, status, full_name, age, character_name, roblox_id, discord_username,
  discord_user_id, answers, submitted_at, decided_at, decided_by, rejection_reason, reject_until,
  interview_status, interview_scheduled_at, interview_reschedules, interview_result,
  access_status, access_changed_at, access_changed_by, updated_at`;
const SUMMARY_COLUMNS = `id, protocol, status, full_name, character_name, roblox_id, discord_username,
  submitted_at, decided_at, interview_status, interview_scheduled_at, interview_result, access_status`;

const STATUS_FILTERS = new Set(Object.values(STATUS));
const INTERVIEW_FILTERS = new Set(Object.values(INTERVIEW));
const ACCESS_FILTERS = new Set(Object.values(ACCESS));
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

async function withTransaction(fn) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

function parseId(raw) {
  const s = String(raw ?? '');
  if (!/^\d{1,18}$/.test(s)) throw new DomainError(400, 'Identificador inválido.');
  return s;
}

function cleanText(raw, { min, max, label }) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (text.length < min || text.length > max) {
    throw new DomainError(400, `${label} deve ter entre ${min} e ${max} caracteres.`);
  }
  if (CONTROL_CHARS.test(text)) throw new DomainError(400, `${label} contém caracteres não permitidos.`);
  return text;
}

function futureDate(raw) {
  if (typeof raw !== 'string') throw new DomainError(400, 'Informe a data da entrevista.');
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) throw new DomainError(400, 'Data inválida.');
  if (date.getTime() <= Date.now()) throw new DomainError(400, 'A data da entrevista precisa estar no futuro.');
  return date;
}

function clampInt(raw, min, max, fallback) {
  const n = Number.parseInt(raw, 10);
  if (!Number.isInteger(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

async function lockApplication(client, id) {
  const { rows } = await client.query(
    `SELECT ${DETAIL_COLUMNS} FROM whitelist_applications WHERE id = $1 FOR UPDATE`,
    [id]
  );
  if (!rows[0]) throw new DomainError(404, 'Candidatura não encontrada.');
  return rows[0];
}

async function recordEvent(client, { applicationId, visibility, action, actor, fromValue = null, toValue = null, detail = null }) {
  await client.query(
    `INSERT INTO application_events (application_id, visibility, action, actor_discord_id, from_value, to_value, detail)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [applicationId, visibility, action, actor, fromValue, toValue, detail]
  );
}

async function audit(client, { actor, action, targetId, detail = null }) {
  await client.query(
    `INSERT INTO audit_log (actor_discord_id, action, target_type, target_id, detail)
     VALUES ($1, $2, 'candidatura', $3, $4)`,
    [actor, action, String(targetId), detail ? JSON.stringify(detail) : null]
  );
}

// Notificação fica pendente até a Fase 4 (envio real ao Discord). A decisão já está salva.
async function enqueue(client, { applicationId, kind, payload }) {
  await client.query(
    `INSERT INTO notifications (application_id, kind, payload) VALUES ($1, $2, $3)`,
    [applicationId, kind, JSON.stringify(payload)]
  );
}

function summary(row) {
  return { id: row.id, protocol: row.protocol, status: row.status, interview_status: row.interview_status, access_status: row.access_status };
}

async function approve(idRaw, actor) {
  const id = parseId(idRaw);
  return withTransaction(async (client) => {
    const app = await lockApplication(client, id);
    if (app.status !== STATUS.EM_ANALISE) {
      throw new DomainError(409, 'Só é possível aprovar candidaturas em análise.');
    }
    // Aprovar NÃO libera o acesso ao jogo. Isso é uma ação separada.
    await client.query(
      `UPDATE whitelist_applications SET status = $2, decided_at = NOW(), decided_by = $3, updated_at = NOW() WHERE id = $1`,
      [id, STATUS.APROVADA, actor]
    );
    await recordEvent(client, { applicationId: id, visibility: 'publico', action: 'aprovada', actor, fromValue: app.status, toValue: STATUS.APROVADA });
    await audit(client, { actor, action: 'aprovar_candidatura', targetId: id, detail: { de: app.status, para: STATUS.APROVADA } });
    await enqueue(client, { applicationId: id, kind: 'decisao', payload: { decisao: STATUS.APROVADA, protocolo: app.protocol } });
    return summary({ ...app, status: STATUS.APROVADA });
  });
}

async function reject(idRaw, actor, reasonRaw) {
  const id = parseId(idRaw);
  const reason = cleanText(reasonRaw, { min: 3, max: 500, label: 'O motivo da reprovação' });
  const rejectUntil = new Date(Date.now() + REJECTION_COOLDOWN_MS);
  return withTransaction(async (client) => {
    const app = await lockApplication(client, id);
    if (app.status !== STATUS.EM_ANALISE) {
      throw new DomainError(409, 'Só é possível reprovar candidaturas em análise.');
    }
    await client.query(
      `UPDATE whitelist_applications
          SET status = $2, rejection_reason = $3, decided_at = NOW(), decided_by = $4, reject_until = $5, updated_at = NOW()
        WHERE id = $1`,
      [id, STATUS.REPROVADA, reason, actor, rejectUntil]
    );
    await recordEvent(client, { applicationId: id, visibility: 'publico', action: 'reprovada', actor, fromValue: app.status, toValue: STATUS.REPROVADA, detail: reason });
    await audit(client, { actor, action: 'reprovar_candidatura', targetId: id, detail: { de: app.status, para: STATUS.REPROVADA, motivo: reason, nova_tentativa_apos: rejectUntil.toISOString() } });
    await enqueue(client, { applicationId: id, kind: 'decisao', payload: { decisao: STATUS.REPROVADA, protocolo: app.protocol } });
    return { ...summary({ ...app, status: STATUS.REPROVADA }), reject_until: rejectUntil };
  });
}

async function addNote(idRaw, actor, bodyRaw) {
  const id = parseId(idRaw);
  const body = cleanText(bodyRaw, { min: 1, max: 2000, label: 'A observação' });
  return withTransaction(async (client) => {
    const exists = await client.query('SELECT 1 FROM whitelist_applications WHERE id = $1', [id]);
    if (!exists.rows[0]) throw new DomainError(404, 'Candidatura não encontrada.');
    const { rows } = await client.query(
      `INSERT INTO application_notes (application_id, author_discord_id, body) VALUES ($1, $2, $3) RETURNING id, created_at`,
      [id, actor, body]
    );
    // A auditoria registra que a nota existe, não o conteúdo.
    await audit(client, { actor, action: 'adicionar_observacao', targetId: id, detail: { nota_id: rows[0].id } });
    return rows[0];
  });
}

const INTERVIEW_ACTIONS = new Set(['agendar', 'reagendar', 'ausencia', 'realizada']);

async function interview(idRaw, actor, { action, scheduledAt, result }) {
  const id = parseId(idRaw);
  if (!INTERVIEW_ACTIONS.has(action)) throw new DomainError(400, 'Ação de entrevista inválida.');
  let parsedResult = null;
  if (action === 'realizada' && result !== undefined && result !== null && result !== '') {
    if (!['aprovado', 'reprovado'].includes(result)) throw new DomainError(400, 'Resultado de entrevista inválido.');
    parsedResult = result;
  }

  return withTransaction(async (client) => {
    const app = await lockApplication(client, id);
    if (app.status !== STATUS.EM_ANALISE) {
      throw new DomainError(409, 'Entrevistas só podem ser alteradas enquanto a candidatura está em análise.');
    }

    const current = app.interview_status;
    let next;
    let scheduled = app.interview_scheduled_at;
    let reschedules = app.interview_reschedules;
    let outcome = app.interview_result;
    let eventAction;

    if (action === 'agendar') {
      if (current !== INTERVIEW.NAO_AGENDADA) throw new DomainError(409, 'A entrevista já foi agendada.');
      scheduled = futureDate(scheduledAt);
      next = INTERVIEW.AGENDADA;
      eventAction = 'entrevista_agendada';
    } else if (action === 'reagendar') {
      if (current !== INTERVIEW.AUSENTE) throw new DomainError(409, 'Só é possível reagendar após a ausência ser registrada.');
      if (app.interview_reschedules >= RESCHEDULE_LIMIT) throw new DomainError(409, 'O limite de reagendamento já foi atingido.');
      scheduled = futureDate(scheduledAt);
      reschedules += 1;
      outcome = null;
      next = INTERVIEW.AGENDADA;
      eventAction = 'entrevista_reagendada';
    } else if (action === 'ausencia') {
      if (current !== INTERVIEW.AGENDADA) throw new DomainError(409, 'Só é possível registrar ausência em entrevista agendada.');
      next = INTERVIEW.AUSENTE;
      eventAction = 'ausencia_registrada';
    } else {
      if (current !== INTERVIEW.AGENDADA) throw new DomainError(409, 'Só é possível marcar como realizada uma entrevista agendada.');
      next = INTERVIEW.REALIZADA;
      outcome = parsedResult;
      eventAction = 'entrevista_realizada';
    }

    await client.query(
      `UPDATE whitelist_applications
          SET interview_status = $2, interview_scheduled_at = $3, interview_reschedules = $4,
              interview_result = $5, updated_at = NOW()
        WHERE id = $1`,
      [id, next, scheduled, reschedules, outcome]
    );
    await recordEvent(client, { applicationId: id, visibility: 'publico', action: eventAction, actor, fromValue: current, toValue: next, detail: outcome });
    await audit(client, { actor, action: `entrevista_${action}`, targetId: id, detail: { de: current, para: next, resultado: outcome, agendada_para: scheduled } });
    if (action === 'agendar' || action === 'realizada') {
      await enqueue(client, { applicationId: id, kind: 'entrevista', payload: { acao: eventAction, protocolo: app.protocol } });
    }
    return { id, interview_status: next, interview_scheduled_at: scheduled, interview_reschedules: reschedules, interview_result: outcome };
  });
}

async function releaseAccess(idRaw, actor) {
  const id = parseId(idRaw);
  return withTransaction(async (client) => {
    const app = await lockApplication(client, id);
    if (app.status !== STATUS.APROVADA) {
      throw new DomainError(409, 'Somente candidaturas aprovadas podem ter o acesso liberado.');
    }
    if (app.access_status === ACCESS.LIBERADO) throw new DomainError(409, 'O acesso já está liberado.');
    await client.query(
      `UPDATE whitelist_applications SET access_status = $2, access_changed_at = NOW(), access_changed_by = $3, updated_at = NOW() WHERE id = $1`,
      [id, ACCESS.LIBERADO, actor]
    );
    await recordEvent(client, { applicationId: id, visibility: 'publico', action: 'acesso_liberado', actor, fromValue: app.access_status, toValue: ACCESS.LIBERADO });
    await audit(client, { actor, action: 'liberar_acesso', targetId: id, detail: { de: app.access_status, para: ACCESS.LIBERADO } });
    await enqueue(client, { applicationId: id, kind: 'acesso', payload: { acao: 'liberado', protocolo: app.protocol } });
    return { id, access_status: ACCESS.LIBERADO };
  });
}

async function revokeAccess(idRaw, actor, reasonRaw) {
  const id = parseId(idRaw);
  const reason = cleanText(reasonRaw, { min: 3, max: 500, label: 'O motivo da revogação' });
  return withTransaction(async (client) => {
    const app = await lockApplication(client, id);
    if (app.access_status !== ACCESS.LIBERADO) throw new DomainError(409, 'Só é possível revogar um acesso liberado.');
    await client.query(
      `UPDATE whitelist_applications SET access_status = $2, access_changed_at = NOW(), access_changed_by = $3, updated_at = NOW() WHERE id = $1`,
      [id, ACCESS.REVOGADO, actor]
    );
    await recordEvent(client, { applicationId: id, visibility: 'publico', action: 'acesso_revogado', actor, fromValue: app.access_status, toValue: ACCESS.REVOGADO });
    await audit(client, { actor, action: 'revogar_acesso', targetId: id, detail: { de: app.access_status, para: ACCESS.REVOGADO, motivo: reason } });
    await enqueue(client, { applicationId: id, kind: 'acesso', payload: { acao: 'revogado', protocolo: app.protocol } });
    return { id, access_status: ACCESS.REVOGADO };
  });
}

// Banimento não é verificado aqui de propósito: nenhuma ação automática muda a whitelist.
async function listApplications(filters = {}) {
  const where = [];
  const params = [];
  if (filters.status) {
    if (!STATUS_FILTERS.has(filters.status)) throw new DomainError(400, 'Situação inválida.');
    params.push(filters.status);
    where.push(`status = $${params.length}`);
  }
  if (filters.interview) {
    if (!INTERVIEW_FILTERS.has(filters.interview)) throw new DomainError(400, 'Situação de entrevista inválida.');
    params.push(filters.interview);
    where.push(`interview_status = $${params.length}`);
  }
  if (filters.access) {
    if (!ACCESS_FILTERS.has(filters.access)) throw new DomainError(400, 'Situação de acesso inválida.');
    params.push(filters.access);
    where.push(`access_status = $${params.length}`);
  }
  const term = typeof filters.q === 'string' ? filters.q.trim().slice(0, 80) : '';
  if (term) {
    const escaped = term.replace(/[\\%_]/g, (m) => `\\${m}`);
    params.push(`%${escaped}%`);
    const p = params.length;
    where.push(`(full_name ILIKE $${p} OR character_name ILIKE $${p} OR protocol ILIKE $${p} OR roblox_id ILIKE $${p} OR discord_username ILIKE $${p})`);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limit = clampInt(filters.limit, 1, 100, 25);
  const offset = clampInt(filters.offset, 0, 1000000, 0);

  const total = await query(`SELECT COUNT(*)::int AS n FROM whitelist_applications ${whereSql}`, params);
  const items = await query(
    `SELECT ${SUMMARY_COLUMNS} FROM whitelist_applications ${whereSql}
      ORDER BY submitted_at DESC, id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset]
  );
  return { items: items.rows, total: total.rows[0].n, limit, offset };
}

async function getDetail(idRaw) {
  const id = parseId(idRaw);
  const { rows } = await query(`SELECT ${DETAIL_COLUMNS} FROM whitelist_applications WHERE id = $1`, [id]);
  if (!rows[0]) throw new DomainError(404, 'Candidatura não encontrada.');
  const notes = await query(
    `SELECT id, author_discord_id, body, created_at FROM application_notes WHERE application_id = $1 ORDER BY created_at, id`,
    [id]
  );
  const events = await query(
    `SELECT action, visibility, actor_discord_id, from_value, to_value, detail, created_at
       FROM application_events WHERE application_id = $1 ORDER BY created_at, id`,
    [id]
  );
  return { application: rows[0], notes: notes.rows, events: events.rows };
}

async function dashboard() {
  const totals = await query(`SELECT
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE status = 'em_analise')::int AS em_analise,
      COUNT(*) FILTER (WHERE status = 'aprovada')::int AS aprovadas,
      COUNT(*) FILTER (WHERE status = 'reprovada')::int AS reprovadas,
      COUNT(*) FILTER (WHERE interview_status = 'agendada')::int AS entrevistas_pendentes,
      COUNT(*) FILTER (WHERE interview_status = 'realizada')::int AS entrevistas_realizadas,
      COUNT(*) FILTER (WHERE status = 'aprovada' AND access_status = 'nao_liberado')::int AS acesso_aguardando
    FROM whitelist_applications`);
  const recent = await query(
    `SELECT action, actor_discord_id, target_id, created_at FROM audit_log ORDER BY created_at DESC, id DESC LIMIT 10`
  );
  return { totals: totals.rows[0], recent: recent.rows };
}

async function listAudit(filters = {}) {
  const limit = clampInt(filters.limit, 1, 100, 50);
  const offset = clampInt(filters.offset, 0, 1000000, 0);
  const { rows } = await query(
    `SELECT actor_discord_id, action, target_type, target_id, detail, created_at
       FROM audit_log ORDER BY created_at DESC, id DESC LIMIT $1 OFFSET $2`,
    [limit, offset]
  );
  return { items: rows, limit, offset };
}

// Visão do candidato: só as próprias candidaturas, sem observações internas.
async function listForCandidate(discordUserId) {
  const { rows } = await query(
    `SELECT id, protocol, status, full_name, character_name, submitted_at, decided_at,
            rejection_reason, reject_until, interview_status, interview_scheduled_at,
            interview_result, access_status
       FROM whitelist_applications WHERE discord_user_id = $1 ORDER BY submitted_at DESC`,
    [discordUserId]
  );
  const ids = rows.map((r) => r.id);
  let events = [];
  if (ids.length) {
    const result = await query(
      `SELECT application_id, action, to_value, created_at FROM application_events
        WHERE application_id = ANY($1::bigint[]) AND visibility = 'publico' ORDER BY created_at, id`,
      [ids]
    );
    events = result.rows;
  }
  const now = Date.now();
  return rows.map((r) => ({
    protocolo: r.protocol,
    status: r.status,
    nome: r.full_name,
    personagem: r.character_name,
    enviada_em: r.submitted_at,
    motivo_reprovacao: r.status === STATUS.REPROVADA ? r.rejection_reason : null,
    nova_tentativa_em: r.status === STATUS.REPROVADA && r.reject_until && new Date(r.reject_until).getTime() > now ? r.reject_until : null,
    entrevista: { status: r.interview_status, agendada_para: r.interview_scheduled_at, resultado: r.interview_result },
    acesso: r.access_status,
    historico: events
      .filter((e) => e.application_id === r.id)
      .map((e) => ({ acao: e.action, para: e.to_value, em: e.created_at })),
  }));
}

module.exports = {
  approve,
  reject,
  addNote,
  interview,
  releaseAccess,
  revokeAccess,
  listApplications,
  getDetail,
  dashboard,
  listAudit,
  listForCandidate,
};
