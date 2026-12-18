const { withTransaction } = require('../database/transaction');
const { DomainError } = require('./errors');
const { STATUS } = require('./rules');
const { PROTOCOL_PATTERN } = require('./protocol');

// Cancelamento pelo próprio candidato, somente enquanto estiver em análise.
// Não é reprovação: não grava motivo nem bloqueia novo envio.
async function cancelByCandidate(protocolRaw, discordUserId) {
  const protocol = String(protocolRaw ?? '');
  if (!PROTOCOL_PATTERN.test(protocol)) throw new DomainError(404, 'Candidatura não encontrada.');

  return withTransaction(async (client) => {
    const { rows } = await client.query(
      'SELECT id, status, discord_user_id FROM whitelist_applications WHERE protocol = $1 FOR UPDATE',
      [protocol]
    );
    const app = rows[0];
    // Mesma resposta para "não existe" e "é de outra pessoa": não revela quais protocolos existem.
    if (!app || app.discord_user_id !== discordUserId) {
      throw new DomainError(404, 'Candidatura não encontrada.');
    }
    if (app.status !== STATUS.EM_ANALISE) {
      throw new DomainError(409, 'Só é possível cancelar candidaturas em análise.');
    }

    await client.query(
      `UPDATE whitelist_applications SET status = 'cancelada', updated_at = NOW() WHERE id = $1`,
      [app.id]
    );
    await client.query(
      `INSERT INTO application_events (application_id, visibility, action, actor_discord_id, from_value, to_value)
       VALUES ($1, 'publico', 'cancelada', $2, 'em_analise', 'cancelada')`,
      [app.id, discordUserId]
    );
    await client.query(
      `INSERT INTO audit_log (actor_discord_id, action, target_type, target_id, detail)
       VALUES ($1, 'cancelar_candidatura', 'candidatura', $2, $3)`,
      [discordUserId, String(app.id), JSON.stringify({ de: 'em_analise', para: 'cancelada' })]
    );
    return { protocol, status: 'cancelada' };
  });
}

module.exports = { cancelByCandidate };
