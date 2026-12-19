const { query, getPool } = require('../database');
const { generateProtocol } = require('./protocol');

const PROTOCOL_CONSTRAINT = 'whitelist_applications_protocol_key';
const IDEMPOTENCY_CONSTRAINT = 'whitelist_applications_idempotency_key_key';
const PENDING_CONSTRAINTS = new Set(['whitelist_pending_roblox_uidx', 'whitelist_pending_discord_uidx']);
const MAX_PROTOCOL_ATTEMPTS = 3;

class DuplicateApplicationError extends Error {
  constructor() {
    super('Já existe uma candidatura em análise para este Roblox ou Discord.');
    this.name = 'DuplicateApplicationError';
  }
}

class IdempotencyConflictError extends Error {
  constructor() {
    super('Chave de idempotência já utilizada.');
    this.name = 'IdempotencyConflictError';
  }
}

async function findByIdempotencyKey(key) {
  const { rows } = await query(
    'SELECT protocol, request_hash, discord_user_id FROM whitelist_applications WHERE idempotency_key = $1',
    [key]
  );
  return rows[0] || null;
}

// Candidatura já aprovada da mesma pessoa: não há motivo para uma nova.
async function findApprovedApplication({ robloxId, discordUsername, discordUserId }) {
  const { rows } = await query(
    `SELECT protocol FROM whitelist_applications
      WHERE status = 'aprovada'
        AND (roblox_id = $1 OR lower(discord_username) = lower($2) OR discord_user_id = $3)
      LIMIT 1`,
    [robloxId, discordUsername, discordUserId]
  );
  return rows[0] || null;
}

// Reprovação recente que ainda bloqueia novo envio (regra de 48 horas).
async function findActiveRejection({ robloxId, discordUsername }) {
  const { rows } = await query(
    `SELECT reject_until FROM whitelist_applications
      WHERE status = 'reprovada' AND reject_until > NOW()
        AND (roblox_id = $1 OR lower(discord_username) = lower($2))
      ORDER BY reject_until DESC LIMIT 1`,
    [robloxId, discordUsername]
  );
  return rows[0] || null;
}

// Grava a candidatura e o evento "enviada" na mesma transação.
// Protocolo colidido volta a um SAVEPOINT e tenta de novo, sem abortar a transação.
async function insertApplication(data, { discordUserId, idempotencyKey, requestHash }) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    let row = null;

    for (let attempt = 1; attempt <= MAX_PROTOCOL_ATTEMPTS && !row; attempt += 1) {
      await client.query('SAVEPOINT attempt');
      try {
        const result = await client.query(
          `INSERT INTO whitelist_applications
             (protocol, status, full_name, age, character_name, roblox_id, discord_username, answers,
              discord_user_id, idempotency_key, request_hash)
           VALUES ($1, 'em_analise', $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING id, protocol, submitted_at`,
          [
            generateProtocol(),
            data.full_name,
            data.age,
            data.character_name,
            data.roblox_id,
            data.discord_username,
            JSON.stringify(data.answers),
            discordUserId,
            idempotencyKey,
            requestHash,
          ]
        );
        row = result.rows[0];
      } catch (err) {
        if (err.code === '23505' && err.constraint === PROTOCOL_CONSTRAINT) {
          await client.query('ROLLBACK TO SAVEPOINT attempt');
          continue;
        }
        throw err;
      }
    }

    if (!row) throw new Error('Não foi possível gerar um protocolo único.');

    await client.query(
      `INSERT INTO application_events (application_id, visibility, action, actor_discord_id, to_value)
       VALUES ($1, 'publico', 'enviada', $2, 'em_analise')`,
      [row.id, discordUserId]
    );

    await client.query('COMMIT');
    return row;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code === '23505') {
      if (PENDING_CONSTRAINTS.has(err.constraint)) throw new DuplicateApplicationError();
      if (err.constraint === IDEMPOTENCY_CONSTRAINT) throw new IdempotencyConflictError();
    }
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  findByIdempotencyKey,
  findActiveRejection,
  findApprovedApplication,
  insertApplication,
  DuplicateApplicationError,
  IdempotencyConflictError,
};
