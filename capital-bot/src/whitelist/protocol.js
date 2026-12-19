const crypto = require('crypto');

// 31 símbolos, sem caracteres ambíguos (0, O, 1, I, L).
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const CODE_LENGTH = 6;

const PROTOCOL_PATTERN = /^CC-\d{4}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/;

// Gerado somente no servidor, com aleatoriedade criptográfica.
// A unicidade final é garantida pelo banco (índice único).
function generateProtocol(date = new Date()) {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    code += ALPHABET[crypto.randomInt(ALPHABET.length)];
  }
  return `CC-${date.getUTCFullYear()}-${code}`;
}

module.exports = { generateProtocol, PROTOCOL_PATTERN };
