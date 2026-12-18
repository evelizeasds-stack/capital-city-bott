const crypto = require('crypto');

// PKCE (RFC 7636): o verificador fica só no servidor; o desafio (S256) é o que vai ao provedor.
function generateVerifier() {
  return crypto.randomBytes(48).toString('base64url');
}

function challengeFor(verifier) {
  return crypto.createHash('sha256').update(verifier).digest('base64url');
}

// State aleatório de uso único. No banco guarda-se só o hash.
function generateState() {
  return crypto.randomBytes(32).toString('base64url');
}

module.exports = { generateVerifier, challengeFor, generateState };
