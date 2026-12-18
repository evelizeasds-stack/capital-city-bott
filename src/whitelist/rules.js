// Regras oficiais da whitelist. Mudanças de regra devem passar por aqui.
const REJECTION_COOLDOWN_MS = 48 * 60 * 60 * 1000; // reprovado só pode reenviar após 48 horas
const RESCHEDULE_LIMIT = 1; // um único reagendamento de entrevista

const LEVELS = ['moderador', 'superior', 'proprietario']; // do menor para o maior

const STATUS = { EM_ANALISE: 'em_analise', APROVADA: 'aprovada', REPROVADA: 'reprovada' };
const INTERVIEW = {
  NAO_AGENDADA: 'nao_agendada',
  AGENDADA: 'agendada',
  REALIZADA: 'realizada',
  AUSENTE: 'ausente',
};
const ACCESS = { NAO_LIBERADO: 'nao_liberado', LIBERADO: 'liberado', REVOGADO: 'revogado' };

function levelAtLeast(level, minimum) {
  const a = LEVELS.indexOf(level);
  const b = LEVELS.indexOf(minimum);
  return a !== -1 && b !== -1 && a >= b;
}

module.exports = {
  REJECTION_COOLDOWN_MS,
  RESCHEDULE_LIMIT,
  LEVELS,
  STATUS,
  INTERVIEW,
  ACCESS,
  levelAtLeast,
};
