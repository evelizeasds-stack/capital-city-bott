// Regras de validação das 25 perguntas da whitelist, aplicadas no servidor.
// Mantém os mesmos ids, tipos, limites e opções de capital-city-site/src/config/questions.js.
// Se o formulário mudar, altere os dois arquivos juntos.

const DISCORD_PATTERN = /^[a-z0-9_.]{2,32}$/i;
const ROBLOX_ID_PATTERN = /^\d{1,20}$/;

const QUESTIONS = [
  // Etapa 1: Identificação
  { id: 'full_name', step: 'identificacao', type: 'text', required: true, minLength: 3, maxLength: 80 },
  { id: 'age', step: 'identificacao', type: 'number', required: true, min: 14, max: 99 },
  { id: 'roblox_id', step: 'identificacao', type: 'text', required: true, pattern: ROBLOX_ID_PATTERN, patternMessage: 'Use apenas números, sem espaços.' },
  { id: 'discord_username', step: 'identificacao', type: 'text', required: true, pattern: DISCORD_PATTERN, patternMessage: 'Use de 2 a 32 letras, números, pontos ou underscores.' },
  { id: 'timezone', step: 'identificacao', type: 'select', required: true, options: ['Brasília (UTC-3)', 'Amazônia (UTC-4)', 'Fernando de Noronha (UTC-2)', 'Outro'] },

  // Etapa 2: Personagem
  { id: 'character_name', step: 'personagem', type: 'text', required: true, minLength: 3, maxLength: 60 },
  { id: 'character_age', step: 'personagem', type: 'number', required: true, min: 14, max: 99 },
  { id: 'character_job', step: 'personagem', type: 'text', required: true, minLength: 2, maxLength: 60 },
  { id: 'character_background', step: 'personagem', type: 'textarea', required: true, minLength: 150, maxLength: 1500 },
  { id: 'character_motivation', step: 'personagem', type: 'textarea', required: true, minLength: 50, maxLength: 600 },

  // Etapa 3: Experiência
  { id: 'rp_experience', step: 'experiencia', type: 'select', required: true, options: ['Não', 'Sim, menos de 1 ano', 'Sim, de 1 a 3 anos', 'Sim, mais de 3 anos'] },
  { id: 'rp_servers', step: 'experiencia', type: 'textarea', required: false, maxLength: 500 },
  { id: 'rdm_explanation', step: 'experiencia', type: 'textarea', required: true, minLength: 30, maxLength: 500 },
  { id: 'metagaming_explanation', step: 'experiencia', type: 'textarea', required: true, minLength: 30, maxLength: 500 },
  { id: 'how_found', step: 'experiencia', type: 'select', required: true, options: ['Discord', 'Roblox', 'Indicação de amigo', 'Redes sociais', 'Outro'] },

  // Etapa 4: Cenários de RP
  { id: 'scenario_police', step: 'cenarios', type: 'textarea', required: true, minLength: 40, maxLength: 600 },
  { id: 'scenario_robbery', step: 'cenarios', type: 'textarea', required: true, minLength: 40, maxLength: 600 },
  { id: 'scenario_injury', step: 'cenarios', type: 'textarea', required: true, minLength: 40, maxLength: 600 },
  { id: 'scenario_conflict', step: 'cenarios', type: 'textarea', required: true, minLength: 40, maxLength: 600 },
  { id: 'scenario_loss', step: 'cenarios', type: 'textarea', required: true, minLength: 40, maxLength: 600 },

  // Etapa 5: Compromisso
  { id: 'weekly_hours', step: 'compromisso', type: 'select', required: true, options: ['Menos de 5 horas', 'De 5 a 10 horas', 'De 10 a 20 horas', 'Mais de 20 horas'] },
  { id: 'has_microphone', step: 'compromisso', type: 'select', required: true, options: ['Sim', 'Não'] },
  { id: 'accept_voice_interview', step: 'compromisso', type: 'checkbox', required: true },
  { id: 'accept_manual_review', step: 'compromisso', type: 'checkbox', required: true },
  { id: 'comments', step: 'compromisso', type: 'textarea', required: false, maxLength: 500 },
];

module.exports = { QUESTIONS };
