const repo = require('./repository');
const { DomainError } = require('./errors');

// Trata o envio com idempotência:
// - mesma chave + mesmos dados  -> devolve o protocolo já criado (replayed: true)
// - mesma chave + dados diferentes -> conflito
// - reprovação recente (48h) bloqueia novo envio
// - pendência em análise bloqueia duplicata (índices únicos no banco)
async function submitApplication({ value, discordUserId, idempotencyKey, requestHash }) {
  const existing = await repo.findByIdempotencyKey(idempotencyKey);
  if (existing) return resolveReplay(existing, discordUserId, requestHash);

  const approved = await repo.findApprovedApplication({
    robloxId: value.roblox_id,
    discordUsername: value.discord_username,
    discordUserId,
  });
  if (approved) throw new DomainError(409, 'Esta conta já possui uma candidatura aprovada.');

  const rejection = await repo.findActiveRejection({
    robloxId: value.roblox_id,
    discordUsername: value.discord_username,
  });
  if (rejection) {
    throw new DomainError(
      409,
      `Nova candidatura disponível a partir de ${new Date(rejection.reject_until).toISOString()}.`
    );
  }

  try {
    const row = await repo.insertApplication(value, { discordUserId, idempotencyKey, requestHash });
    return { protocol: row.protocol, replayed: false };
  } catch (err) {
    if (err instanceof repo.DuplicateApplicationError) {
      throw new DomainError(409, 'Já existe uma candidatura em análise para este Roblox ou Discord.');
    }
    if (err instanceof repo.IdempotencyConflictError) {
      // Corrida: outra requisição com a mesma chave gravou primeiro.
      const winner = await repo.findByIdempotencyKey(idempotencyKey);
      if (winner) return resolveReplay(winner, discordUserId, requestHash);
    }
    throw err;
  }
}

function resolveReplay(existing, discordUserId, requestHash) {
  if (existing.request_hash === requestHash && existing.discord_user_id === discordUserId) {
    return { protocol: existing.protocol, replayed: true };
  }
  throw new DomainError(409, 'Esta chave de envio já foi usada com outros dados.');
}

module.exports = { submitApplication };
