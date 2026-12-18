const config = require('../config');

// Cookies de sessão: HttpOnly sempre; Secure e prefixo __Host- em produção.
// SameSite vem da configuração (Lax no mesmo site; None só com Secure em cross-site).
const BASE_NAMES = { admin: 'cc_admin', candidate: 'cc_candidate' };

function cookieName(purpose) {
  if (!BASE_NAMES[purpose]) throw new Error('Finalidade de cookie inválida.');
  return config.cookies.secure ? `__Host-${BASE_NAMES[purpose]}` : BASE_NAMES[purpose];
}

function buildSetCookie(name, value, { maxAgeSec, expires } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', `SameSite=${config.cookies.sameSite}`];
  if (config.cookies.secure) parts.push('Secure');
  if (maxAgeSec !== undefined) parts.push(`Max-Age=${maxAgeSec}`);
  if (expires) parts.push(`Expires=${expires.toUTCString()}`);
  return parts.join('; ');
}

function setSessionCookie(res, purpose, token, expiresAt) {
  const maxAgeSec = Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
  res.append('Set-Cookie', buildSetCookie(cookieName(purpose), token, { maxAgeSec, expires: expiresAt }));
}

function clearSessionCookie(res, purpose) {
  res.append('Set-Cookie', buildSetCookie(cookieName(purpose), '', { maxAgeSec: 0, expires: new Date(0) }));
}

module.exports = { cookieName, buildSetCookie, setSessionCookie, clearSessionCookie };
