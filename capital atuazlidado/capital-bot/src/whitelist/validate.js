const { QUESTIONS } = require('./questions');

const KNOWN_QUESTION_IDS = new Set(QUESTIONS.map((q) => q.id));
const IDENTITY_FIELDS = ['full_name', 'age', 'character_name', 'roblox_id', 'discord_username'];
const ALLOWED_TOP_LEVEL = new Set([...IDENTITY_FIELDS, 'answers']);
// Caracteres de controle (exceto tab, LF e CR) não devem chegar ao banco.
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

// Objeto sem protótipo: chaves vindas do cliente não podem colidir com propriedades internas.
function newErrors() {
  return Object.create(null);
}

function addError(errors, key, message) {
  if (!(key in errors)) errors[key] = message;
}

// Valida uma pergunta. Retorna o valor limpo ou null se houver erro.
function checkQuestion(q, input, errors) {
  if (q.type === 'checkbox') {
    if (typeof input !== 'boolean') {
      addError(errors, q.id, 'Valor inválido.');
      return null;
    }
    if (q.required && input !== true) {
      addError(errors, q.id, 'Marque esta opção para continuar.');
      return null;
    }
    return input;
  }

  if (q.type === 'number') {
    if (input === null || input === undefined || input === '') {
      if (q.required) addError(errors, q.id, 'Campo obrigatório.');
      return null;
    }
    if (typeof input !== 'number' || !Number.isInteger(input)) {
      addError(errors, q.id, 'Informe um número inteiro.');
      return null;
    }
    if (input < q.min || input > q.max) {
      addError(errors, q.id, `Use um valor entre ${q.min} e ${q.max}.`);
      return null;
    }
    return input;
  }

  // text, textarea e select
  if (input !== null && input !== undefined && typeof input !== 'string') {
    addError(errors, q.id, 'Valor inválido.');
    return null;
  }
  const text = typeof input === 'string' ? input.trim() : '';

  if (CONTROL_CHARS.test(text)) {
    addError(errors, q.id, 'Caracteres não permitidos.');
    return null;
  }
  if (!text) {
    if (q.required) {
      addError(errors, q.id, 'Campo obrigatório.');
      return null;
    }
    return '';
  }
  if (q.type === 'select' && !q.options.includes(text)) {
    addError(errors, q.id, 'Escolha uma opção válida.');
    return null;
  }
  if (q.minLength && text.length < q.minLength) {
    addError(errors, q.id, `Use pelo menos ${q.minLength} caracteres.`);
    return null;
  }
  if (q.maxLength && text.length > q.maxLength) {
    addError(errors, q.id, `Use no máximo ${q.maxLength} caracteres.`);
    return null;
  }
  if (q.pattern && !q.pattern.test(text)) {
    addError(errors, q.id, q.patternMessage);
    return null;
  }
  return text;
}

// Valida o corpo completo da candidatura.
// As respostas (answers) são a fonte da verdade; os campos principais precisam bater com elas.
// Os erros carregam só os nomes dos campos e mensagens genéricas, nunca os valores enviados.
function validateApplication(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, errors: { _body: 'Dados inválidos.' } };
  }

  const errors = newErrors();

  for (const key of Object.keys(body)) {
    if (!ALLOWED_TOP_LEVEL.has(key)) addError(errors, key, 'Campo não reconhecido.');
  }

  const answers = body.answers;
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
    addError(errors, 'answers', 'Respostas ausentes ou em formato inválido.');
    return { ok: false, errors };
  }

  for (const key of Object.keys(answers)) {
    if (!KNOWN_QUESTION_IDS.has(key)) addError(errors, key, 'Campo não reconhecido.');
  }

  const clean = {};
  for (const q of QUESTIONS) {
    clean[q.id] = checkQuestion(q, answers[q.id], errors);
  }

  for (const key of IDENTITY_FIELDS) {
    if (!(key in body)) {
      addError(errors, key, 'Campo obrigatório.');
      continue;
    }
    const sent = key === 'age' ? body.age : typeof body[key] === 'string' ? body[key].trim() : body[key];
    if (sent !== clean[key]) addError(errors, key, 'Não confere com as respostas.');
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      full_name: clean.full_name,
      age: clean.age,
      character_name: clean.character_name,
      roblox_id: clean.roblox_id,
      discord_username: clean.discord_username,
      answers: clean,
    },
  };
}

module.exports = { validateApplication };
