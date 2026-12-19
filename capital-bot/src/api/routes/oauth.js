const crypto = require('crypto');
const express = require('express');
const config = require('../../config');
const oauth = require('../../auth/oauth');
const { generateVerifier, challengeFor, generateState } = require('../../auth/pkce');
const { query } = require('../../database');
const { createSession, hashToken, loadSession, liveAdminLevel } = require('../../auth/session');
const { setSessionCookie, cookieName } = require('../../auth/cookies');
const { linkRoblox, getLinkForDiscord, LinkConflictError } = require('../../auth/links');
const { wrap } = require('../asyncHandler');
const { createLogger } = require('../../utils/logger');

const log = createLogger('oauth');
const router = express.Router();
const STATE_TTL_MS = 10 * 60 * 1000;
const PURPOSES = ['admin_login', 'candidate_login'];

// Cria um state de uso único. Só o hash vai para o banco.
async function createState({ provider, purpose, codeVerifier = null, sessionHash = null }) {
  const state = generateState();
  await query(
    `INSERT INTO oauth_states (state_hash, provider, purpose, code_verifier, session_hash, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [hashToken(state), provider, purpose, codeVerifier, sessionHash, new Date(Date.now() + STATE_TTL_MS)]
  );
  return state;
}

// Consome o state de forma atômica: só uma requisição consegue usá-lo.
async function consumeState(state, provider) {
  if (typeof state !== 'string' || state.length < 20 || state.length > 200) return null;
  const { rows } = await query(
    `UPDATE oauth_states SET consumed_at = NOW()
      WHERE state_hash = $1 AND provider = $2 AND consumed_at IS NULL AND expires_at > NOW()
      RETURNING purpose, code_verifier, session_hash`,
    [hashToken(state), provider]
  );
  return rows[0] || null;
}

// Redireciona para o site com um código de erro fixo. Nunca coloca dados pessoais ou tokens na URL.
function fail(res, code, purpose = 'candidate_login') {
  const base = config.oauth.frontendUrl;
  const path = purpose === 'admin_login' ? '/admin' : '/painel';
  return res.redirect(302, `${base}${path}?erro=${encodeURIComponent(code)}`);
}

function requireConfigured(provider) {
  return (req, res, next) => {
    if (!oauth.isConfigured(provider)) {
      return res.status(503).json({ ok: false, error: 'Login não configurado neste ambiente.' });
    }
    return next();
  };
}

router.get('/api/auth/providers', (req, res) => {
  res.json({ ok: true, data: { discord: oauth.isConfigured('discord'), roblox: oauth.isConfigured('roblox') } });
});

// ---------- Discord ----------

router.get('/api/auth/discord/start', requireConfigured('discord'), wrap(async (req, res) => {
  const purpose = req.query.purpose === 'admin_login' ? 'admin_login' : 'candidate_login';
  if (!PURPOSES.includes(purpose)) return res.status(400).json({ ok: false, error: 'Finalidade inválida.' });
  const state = await createState({ provider: 'discord', purpose });
  return res.redirect(302, oauth.authorizeUrl('discord', state));
}));

router.get('/api/auth/discord/callback', requireConfigured('discord'), wrap(async (req, res) => {
  if (req.query.error) return fail(res, 'cancelado');

  const row = await consumeState(req.query.state, 'discord');
  if (!row) return fail(res, 'state_invalido');
  if (typeof req.query.code !== 'string' || req.query.code.length === 0 || req.query.code.length > 512) {
    return fail(res, 'cancelado', row.purpose);
  }

  let identity;
  try {
    identity = await oauth.discordIdentity(req.query.code);
  } catch (err) {
    log.warn(`Falha no login Discord: ${err.message}`);
    return fail(res, 'falha_provedor', row.purpose);
  }

  if (row.purpose === 'admin_login') {
    // Só quem tem cargo ativo na equipe entra no painel. O cargo é conferido no banco.
    const level = await liveAdminLevel(identity.id);
    await query(
      `INSERT INTO audit_log (actor_discord_id, action, target_type, target_id, detail) VALUES ($1, $2, 'sessao', $1, $3)`,
      [identity.id, level ? 'login_administrativo' : 'login_negado', JSON.stringify({ nivel: level || null })]
    );
    if (!level) return fail(res, 'sem_permissao', 'admin_login');
    const session = await createSession({ purpose: 'admin', discordUserId: identity.id, discordUsername: identity.username, displayName: identity.username, level });
    setSessionCookie(res, 'admin', session.token, session.expiresAt);
    return res.redirect(302, `${config.oauth.frontendUrl}/admin`);
  }

  // Login de candidato: o vínculo Roblox é recuperado do banco, nunca do navegador.
  const link = await getLinkForDiscord(identity.id);
  const session = await createSession({
    purpose: 'candidate',
    discordUserId: identity.id,
    discordUsername: identity.username,
    displayName: identity.username,
    robloxUserId: link ? link.roblox_user_id : null,
  });
  setSessionCookie(res, 'candidate', session.token, session.expiresAt);
  return res.redirect(302, `${config.oauth.frontendUrl}/painel`);
}));

// ---------- Roblox (vinculação, exige sessão de candidato) ----------

router.get('/api/auth/roblox/start', requireConfigured('roblox'), wrap(async (req, res) => {
  const session = await loadSession(req, 'candidate');
  if (!session) return res.status(401).json({ ok: false, error: 'Entre com sua conta Discord para vincular o Roblox.' });

  // O state fica preso a esta sessão: outra pessoa não consegue concluir o vínculo.
  const token = req.headers.cookie ? cookieValue(req, cookieName('candidate')) : null;
  const verifier = generateVerifier();
  const state = await createState({
    provider: 'roblox',
    purpose: 'link_roblox',
    codeVerifier: verifier,
    sessionHash: token ? hashToken(token) : null,
  });
  return res.redirect(302, oauth.authorizeUrl('roblox', state, {
    code_challenge: challengeFor(verifier),
    code_challenge_method: 'S256',
  }));
}));

router.get('/api/auth/roblox/callback', requireConfigured('roblox'), wrap(async (req, res) => {
  if (req.query.error) return fail(res, 'cancelado');

  const row = await consumeState(req.query.state, 'roblox');
  if (!row || row.purpose !== 'link_roblox') return fail(res, 'state_invalido');

  const token = cookieValue(req, cookieName('candidate'));
  const session = await loadSession(req, 'candidate');
  if (!token || !session || !row.session_hash || hashToken(token) !== row.session_hash) {
    return fail(res, 'sessao_invalida');
  }
  if (typeof req.query.code !== 'string' || req.query.code.length === 0 || req.query.code.length > 512) {
    return fail(res, 'cancelado');
  }

  let identity;
  try {
    identity = await oauth.robloxIdentity(req.query.code, row.code_verifier);
  } catch (err) {
    log.warn(`Falha no vínculo Roblox: ${err.message}`);
    return fail(res, 'falha_provedor');
  }

  try {
    await linkRoblox(session.discord_user_id, identity.id, session.discord_username);
  } catch (err) {
    if (err instanceof LinkConflictError) return fail(res, 'conta_ja_vinculada');
    throw err;
  }

  await query(`UPDATE auth_sessions SET roblox_user_id = $2 WHERE token_hash = $1`, [hashToken(token), identity.id]);
  return res.redirect(302, `${config.oauth.frontendUrl}/painel?vinculo=ok`);
}));

function cookieValue(req, name) {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx !== -1 && part.slice(0, idx).trim() === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

module.exports = router;
