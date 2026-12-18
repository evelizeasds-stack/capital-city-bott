const config = require('../config');

// Verifica se o membro possui algum dos cargos administrativos configurados.
function isAdmin(member) {
  if (!member || !member.roles) return false;
  const roles = member.roles.cache ?? member.roles;
  return config.discord.adminRoleIds.some((id) => roles.has(id));
}

module.exports = { isAdmin };
