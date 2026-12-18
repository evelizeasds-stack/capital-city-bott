const { query } = require('../database');
const { withTransaction } = require('../database/transaction');
const { DomainError } = require('../whitelist/errors');

// Níveis que o proprietário pode conceder. O proprietário não é concedido por esta API.
const GRANTABLE_LEVELS = ['moderador', 'superior'];
const DISCORD_ID = /^\d{5,25}$/;

function validDiscordId(raw) {
  const id = String(raw ?? '');
  if (!DISCORD_ID.test(id)) throw new DomainError(400, 'Identificador do Discord inválido.');
  return id;
}

async function writeAudit(client, { actor, action, target, detail }) {
  await client.query(
    `INSERT INTO audit_log (actor_discord_id, action, target_type, target_id, detail) VALUES ($1, $2, 'cargo', $3, $4)`,
    [actor, action, target, JSON.stringify(detail)]
  );
}

async function listStaff() {
  const { rows } = await query(
    `SELECT discord_user_id, level, display_name, granted_by, granted_at FROM staff_members
      ORDER BY CASE level WHEN 'proprietario' THEN 0 WHEN 'superior' THEN 1 ELSE 2 END, granted_at`
  );
  return rows;
}

// Concede ou altera um cargo. Nunca altera o proprietário.
async function grantLevel(actor, targetRaw, level) {
  const target = validDiscordId(targetRaw);
  if (!GRANTABLE_LEVELS.includes(level)) throw new DomainError(400, 'Nível inválido. Use moderador ou superior.');

  return withTransaction(async (client) => {
    const existing = await client.query('SELECT level FROM staff_members WHERE discord_user_id = $1 FOR UPDATE', [target]);
    if (existing.rows[0] && existing.rows[0].level === 'proprietario') {
      throw new DomainError(403, 'O proprietário não pode ser alterado por esta ação.');
    }
    await client.query(
      `INSERT INTO staff_members (discord_user_id, level, granted_by) VALUES ($1, $2, $3)
       ON CONFLICT (discord_user_id) DO UPDATE SET level = EXCLUDED.level, granted_by = EXCLUDED.granted_by, updated_at = NOW()`,
      [target, level, actor]
    );
    await writeAudit(client, {
      actor,
      action: existing.rows[0] ? 'alterar_cargo' : 'conceder_cargo',
      target,
      detail: { nivel_anterior: existing.rows[0] ? existing.rows[0].level : null, nivel_novo: level },
    });
    return { discord_user_id: target, level };
  });
}

// Remove um cargo. O proprietário não pode ser removido.
async function revokeLevel(actor, targetRaw) {
  const target = validDiscordId(targetRaw);
  return withTransaction(async (client) => {
    const existing = await client.query('SELECT level FROM staff_members WHERE discord_user_id = $1 FOR UPDATE', [target]);
    if (!existing.rows[0]) throw new DomainError(404, 'Cargo não encontrado.');
    if (existing.rows[0].level === 'proprietario') {
      throw new DomainError(403, 'O proprietário não pode ser removido por esta ação.');
    }
    await client.query('DELETE FROM staff_members WHERE discord_user_id = $1', [target]);
    await writeAudit(client, { actor, action: 'remover_cargo', target, detail: { nivel_removido: existing.rows[0].level } });
    return { discord_user_id: target, removed: true };
  });
}

// Define o proprietário inicial a partir da configuração. Não transfere nem substitui um proprietário existente.
async function bootstrapOwner(discordIdRaw) {
  const owner = validDiscordId(discordIdRaw);
  try {
    return await withTransaction(async (client) => {
      const current = await client.query(`SELECT discord_user_id FROM staff_members WHERE level = 'proprietario'`);
      if (current.rows[0]) return { created: false, owner: current.rows[0].discord_user_id };
      await client.query(
        `INSERT INTO staff_members (discord_user_id, level, granted_by) VALUES ($1, 'proprietario', 'configuracao')`,
        [owner]
      );
      await writeAudit(client, { actor: 'configuracao', action: 'definir_proprietario', target: owner, detail: { origem: 'OWNER_DISCORD_ID' } });
      return { created: true, owner };
    });
  } catch (err) {
    // Outra instância definiu o proprietário ao mesmo tempo: o índice único do banco vence.
    if (err.code === '23505') {
      const { rows } = await query(`SELECT discord_user_id FROM staff_members WHERE level = 'proprietario'`);
      return { created: false, owner: rows[0] ? rows[0].discord_user_id : null };
    }
    throw err;
  }
}

module.exports = { listStaff, grantLevel, revokeLevel, bootstrapOwner, GRANTABLE_LEVELS };
