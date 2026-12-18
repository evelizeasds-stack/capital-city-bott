const crypto = require('crypto');
const { query } = require('../database');
const { levelAtLeast } = require('../whitelist/rules');
const { cookieName } = require('./cookies');

// Sessões de candidato e de administrador. Guarda-se só o hash SHA-256 do token.
const TTL_MS = { admin: 12 * 60 * 60 * 1000, candidate: 24 * 60 * 60 * 1000 };
const PURPOSES = Object.keys(TTL_MS);

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

// Criada pelo callback do OAuth (Fase 2) e pelos testes.
async function createSession({ purpose, discordUserId, discordUsername = null, displayName = null, level = null, robloxUserId = null }) {
  if (!PURPOSES.includes(purpose)) throw new Error('Finalidade de sessão inválida.');
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + TTL_MS[purpose]);
  await query(
    `INSERT INTO auth_sessions (token_hash, purpose, discord_user_id, discord_username, display_name, level, roblox_user_id, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [hashToken(token), purpose, discordUserId, discordUsername, displayName, level, robloxUserId, expiresAt]
  );
  await query(`DELETE FROM auth_sessions WHERE expires_at < NOW() - INTERVAL '1 day'`);
  return { token, expiresAt };
}

function readCookie(req, name) {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

function tokenFromRequest(req, purpose) {
  const token = readCookie(req, cookieName(purpose));
  return token && token.length <= 200 ? token : null;
}

async function loadSession(req, purpose) {
  const token = tokenFromRequest(req, purpose);
  if (!token) return null;
  const { rows } = await query(
    `SELECT discord_user_id, discord_username, display_name, level, roblox_user_id, expires_at
       FROM auth_sessions
      WHERE token_hash = $1 AND purpose = $2 AND expires_at > NOW()`,
    [hashToken(token), purpose]
  );
  return rows[0] || null;
}

// Revoga a sessão no servidor (logout). Não basta apagar o cookie no navegador.
async function revokeSession(req, purpose) {
  const token = tokenFromRequest(req, purpose);
  if (token) await query('DELETE FROM auth_sessions WHERE token_hash = $1 AND purpose = $2', [hashToken(token), purpose]);
}

// Nível vem SEMPRE da tabela de cargos. Sem cargo ativo, a sessão não vale mais.
async function liveAdminLevel(discordUserId) {
  const { rows } = await query('SELECT level FROM staff_members WHERE discord_user_id = $1', [discordUserId]);
  return rows[0] ? rows[0].level : null;
}

function requireAdmin(minLevel = 'moderador') {
  return async (req, res, next) => {
    try {
      const session = await loadSession(req, 'admin');
      if (!session) {
        return res.status(401).json({ ok: false, error: 'Acesso restrito. Entre com uma conta autorizada.' });
      }
      const level = await liveAdminLevel(session.discord_user_id);
      if (!level) {
        return res.status(401).json({ ok: false, error: 'Acesso restrito. Entre com uma conta autorizada.' });
      }
      if (!levelAtLeast(level, minLevel)) {
        return res.status(403).json({ ok: false, error: 'Você não tem permissão para esta ação.' });
      }
      req.admin = { id: session.discord_user_id, level, name: session.display_name };
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

function requireCandidate() {
  return async (req, res, next) => {
    try {
      const session = await loadSession(req, 'candidate');
      if (!session) {
        return res.status(401).json({ ok: false, error: 'Entre com sua conta para continuar.' });
      }
      req.candidate = {
        discordUserId: session.discord_user_id,
        discordUsername: session.discord_username,
        robloxUserId: session.roblox_user_id,
      };
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

module.exports = {
  createSession,
  hashToken,
  loadSession,
  revokeSession,
  liveAdminLevel,
  requireAdmin,
  requireCandidate,
};
