// Erro de regra de negócio com status HTTP explícito. A mensagem é segura para mostrar ao usuário.
class DomainError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'DomainError';
    this.status = status;
  }
}

module.exports = { DomainError };
