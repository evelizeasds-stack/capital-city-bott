const { Pool } = require('pg');
const config = require('../config');
const { createLogger } = require('../utils/logger');

const log = createLogger('database');

let pool = null;
// Uma vez iniciado o encerramento, o processo não cria mais conexões.
let closed = false;

// Configuração SSL:
// - DATABASE_SSL=false: sem SSL (apenas desenvolvimento local).
// - DATABASE_SSL=true: SSL com verificação do certificado (padrão seguro).
//   Se o provedor usar CA própria, informe o certificado em DATABASE_SSL_CA.
// - DATABASE_SSL_REJECT_UNAUTHORIZED=false: desliga a verificação (não recomendado).
function buildSslOption() {
  if (!config.database.ssl) return false;

  const ssl = { rejectUnauthorized: config.database.sslRejectUnauthorized };

  if (config.database.sslCa) {
    ssl.ca = config.database.sslCa;
  }

  if (!config.database.sslRejectUnauthorized) {
    log.warn('Verificação do certificado SSL do banco DESATIVADA. Não use isso em produção.');
  }

  return ssl;
}

function getPool() {
  if (closed) {
    throw new Error('Banco de dados encerrado. Novas consultas não são permitidas.');
  }

  if (!pool) {
    pool = new Pool({
      connectionString: config.database.url,
      ssl: buildSslOption(),
      // Limites pensados para o Railway: poucas conexões por serviço.
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
      statement_timeout: 15000,
      application_name: 'capital-city-bot',
    });

    pool.on('error', (err) => {
      // Registra só a mensagem, sem detalhes de conexão.
      log.error(`Erro em cliente ocioso do PostgreSQL: ${err.message}`);
    });
  }

  return pool;
}

async function connect() {
  const client = await getPool().connect();
  try {
    await client.query('SELECT 1');
    log.info('Conectado ao PostgreSQL.');
  } catch (err) {
    log.error(`Falha ao testar conexão com o PostgreSQL: ${err.message}`);
    throw err;
  } finally {
    client.release();
  }
}

// Executa uma consulta. Em caso de erro, registra um resumo e relança o erro original.
async function query(text, params = []) {
  try {
    return await getPool().query(text, params);
  } catch (err) {
    log.error(`Erro em consulta SQL: ${err.code || 'sem código'} - ${err.message}`);
    throw err;
  }
}

// Encerra o pool de forma controlada. Depois disso, novas consultas são recusadas.
async function close() {
  closed = true;
  if (!pool) return;

  const current = pool;
  pool = null;

  try {
    await current.end();
    log.info('Pool do PostgreSQL encerrado.');
  } catch (err) {
    log.error(`Erro ao encerrar o pool do PostgreSQL: ${err.message}`);
    throw err;
  }
}

// Estatísticas do pool para diagnóstico. Não inclui string de conexão nem credenciais.
function getStats() {
  if (!pool) return { active: false };
  return {
    active: true,
    total: pool.totalCount,
    idle: pool.idleCount,
    waiting: pool.waitingCount,
  };
}

module.exports = { connect, query, close, getPool, getStats };
