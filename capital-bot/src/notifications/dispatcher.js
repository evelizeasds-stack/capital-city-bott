const { query } = require('../database');
const { withTransaction } = require('../database/transaction');

// Envio das notificações pendentes. Cada envio é uma transação com bloqueio de linha:
// duas instâncias nunca enviam a mesma notificação. Falha de envio NÃO desfaz a decisão,
// que já está salva no banco; a notificação fica pendente para nova tentativa.
const MAX_ATTEMPTS = 5;
const BATCH_SIZE = 20;
let sender = null;

function setSender(fn) {
  sender = fn;
}

// Mensagens só usam o protocolo e o tipo de decisão. Nunca observações, respostas ou motivos internos.
const TEMPLATES = {
  decisao: (p) => `CAPITAL CITY: sua candidatura ${p.protocolo} foi ${p.decisao}. Acesse o painel do candidato para ver os detalhes.`,
  entrevista: (p) => `CAPITAL CITY: houve uma atualização na entrevista da candidatura ${p.protocolo}. Acesse o painel do candidato.`,
  acesso: (p) => `CAPITAL CITY: houve uma atualização no acesso da candidatura ${p.protocolo}. Acesse o painel do candidato.`,
};

function buildMessage(kind, payload) {
  const template = TEMPLATES[kind];
  if (!template) throw new Error(`Tipo de notificação desconhecido: ${kind}`);
  return template(payload);
}

// Erro registrado sem vazar conteúdo: remove sequências longas que podem ser tokens ou segredos.
function safeError(err) {
  const code = err && err.code ? String(err.code).slice(0, 40) : 'erro';
  const message = String((err && err.message) || '').replace(/[A-Za-z0-9_\-.]{24,}/g, '[oculto]').slice(0, 160);
  return `${code}: ${message}`;
}

async function dispatchPending({ limit = BATCH_SIZE } = {}) {
  if (!sender) return { skipped: true, sent: 0, retry: 0, failed: 0 };

  const candidates = await query(
    `SELECT n.id, n.kind, n.payload, a.discord_user_id
       FROM notifications n
       LEFT JOIN whitelist_applications a ON a.id = n.application_id
      WHERE n.status = 'pendente' AND n.attempts < $2
      ORDER BY n.created_at, n.id
      LIMIT $1`,
    [limit, MAX_ATTEMPTS]
  );

  const counts = { skipped: false, sent: 0, retry: 0, failed: 0 };
  for (const item of candidates.rows) {
    const outcome = await withTransaction(async (client) => {
      // SKIP LOCKED: se outra instância já pegou esta linha, ela é ignorada.
      const locked = await client.query(
        `SELECT status, attempts FROM notifications WHERE id = $1 FOR UPDATE SKIP LOCKED`,
        [item.id]
      );
      if (!locked.rows[0] || locked.rows[0].status !== 'pendente') return 'skip';

      try {
        if (!item.discord_user_id) throw new Error('Notificação sem destinatário.');
        await sender({
          discordUserId: item.discord_user_id,
          message: buildMessage(item.kind, item.payload),
        });
        await client.query(
          `UPDATE notifications SET status = 'enviada', attempts = attempts + 1, last_error = NULL, updated_at = NOW() WHERE id = $1`,
          [item.id]
        );
        return 'sent';
      } catch (err) {
        const attempts = locked.rows[0].attempts + 1;
        const status = attempts >= MAX_ATTEMPTS ? 'falhou' : 'pendente';
        await client.query(
          `UPDATE notifications SET status = $2, attempts = $3, last_error = $4, updated_at = NOW() WHERE id = $1`,
          [item.id, status, attempts, safeError(err)]
        );
        return status === 'falhou' ? 'failed' : 'retry';
      }
    });

    if (outcome === 'sent') counts.sent += 1;
    if (outcome === 'retry') counts.retry += 1;
    if (outcome === 'failed') counts.failed += 1;
  }
  return counts;
}

module.exports = { setSender, dispatchPending, buildMessage, safeError, MAX_ATTEMPTS };
