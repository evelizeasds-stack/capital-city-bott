const { withTransaction } = require('../database/transaction');
const { query } = require('../database');

class LinkConflictError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LinkConflictError';
  }
}

// Vincula o Roblox verificado ao Discord verificado. Nunca sobrescreve um vínculo existente.
async function linkRoblox(discordUserId, robloxUserId, discordUsername) {
  try {
    return await withTransaction(async (client) => {
      const byDiscord = await client.query('SELECT roblox_user_id FROM account_links WHERE discord_user_id = $1 FOR UPDATE', [discordUserId]);
      const byRoblox = await client.query('SELECT discord_user_id FROM account_links WHERE roblox_user_id = $1 FOR UPDATE', [robloxUserId]);

      if (byDiscord.rows[0] && byDiscord.rows[0].roblox_user_id !== robloxUserId) {
        throw new LinkConflictError('Esta conta Discord já está vinculada a outra conta Roblox.');
      }
      if (byRoblox.rows[0] && byRoblox.rows[0].discord_user_id !== discordUserId) {
        throw new LinkConflictError('Esta conta Roblox já está vinculada a outro cadastro.');
      }
      if (byDiscord.rows[0]) return { created: false };

      await client.query(
        `INSERT INTO account_links (discord_user_id, roblox_user_id, discord_username) VALUES ($1, $2, $3)`,
        [discordUserId, robloxUserId, discordUsername]
      );
      return { created: true };
    });
  } catch (err) {
    // Duas requisições simultâneas: a chave primária ou a chave única do Roblox decide.
    if (err.code === '23505') throw new LinkConflictError('Conta já vinculada a outro cadastro.');
    throw err;
  }
}

async function getLinkForDiscord(discordUserId) {
  const { rows } = await query('SELECT roblox_user_id FROM account_links WHERE discord_user_id = $1', [discordUserId]);
  return rows[0] || null;
}

module.exports = { linkRoblox, getLinkForDiscord, LinkConflictError };
