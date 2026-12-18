const { getPool } = require('./index');
const { createLogger } = require('../utils/logger');

const log = createLogger('migrate');

// Chave fixa do advisory lock do PostgreSQL. Todas as instâncias do bot usam a mesma chave,
// então apenas uma por vez pode executar migrações.
const MIGRATION_LOCK_ID = 727274001;

// Tempo máximo de uma sessão de migração (inclui a espera pelo lock).
const MIGRATION_STATEMENT_TIMEOUT = '120s';

// Nesta etapa só existe a tabela de controle de migrações.
// As tabelas da whitelist serão criadas nas próximas etapas.
// Regra: nunca altere uma migração já aplicada. Para mudar algo, adicione uma nova.
const MIGRATIONS = [
  {
    id: '001_schema_migrations',
    sql: `
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `,
  },
  {
    id: '002_whitelist_applications',
    sql: `
      CREATE TABLE IF NOT EXISTS whitelist_applications (
        id BIGSERIAL PRIMARY KEY,
        protocol TEXT NOT NULL CONSTRAINT whitelist_applications_protocol_key UNIQUE,
        status TEXT NOT NULL DEFAULT 'em_analise'
          CONSTRAINT whitelist_applications_status_check CHECK (status IN ('em_analise', 'aprovada', 'reprovada')),
        full_name TEXT NOT NULL,
        age SMALLINT NOT NULL CONSTRAINT whitelist_applications_age_check CHECK (age BETWEEN 14 AND 99),
        character_name TEXT NOT NULL,
        roblox_id TEXT NOT NULL CONSTRAINT whitelist_applications_roblox_format CHECK (roblox_id ~ '^[0-9]{1,20}$'),
        discord_username TEXT NOT NULL,
        answers JSONB NOT NULL,
        roblox_verified BOOLEAN NOT NULL DEFAULT FALSE,
        discord_verified BOOLEAN NOT NULL DEFAULT FALSE,
        submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      -- Impede duas candidaturas pendentes para o mesmo Roblox ou Discord.
      -- Depois de uma reprovação, a pessoa pode se candidatar de novo.
      CREATE UNIQUE INDEX IF NOT EXISTS whitelist_pending_roblox_uidx
        ON whitelist_applications (roblox_id) WHERE status = 'em_analise';
      CREATE UNIQUE INDEX IF NOT EXISTS whitelist_pending_discord_uidx
        ON whitelist_applications (lower(discord_username)) WHERE status = 'em_analise';
      CREATE INDEX IF NOT EXISTS whitelist_applications_submitted_idx
        ON whitelist_applications (submitted_at);
    `,
  },
  {
    id: '003_whitelist_operations',
    sql: `
      ALTER TABLE whitelist_applications
        ADD COLUMN IF NOT EXISTS discord_user_id TEXT,
        ADD COLUMN IF NOT EXISTS idempotency_key TEXT CONSTRAINT whitelist_applications_idempotency_key_key UNIQUE,
        ADD COLUMN IF NOT EXISTS request_hash TEXT,
        ADD COLUMN IF NOT EXISTS decided_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS decided_by TEXT,
        ADD COLUMN IF NOT EXISTS rejection_reason TEXT,
        ADD COLUMN IF NOT EXISTS reject_until TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS interview_status TEXT NOT NULL DEFAULT 'nao_agendada'
          CONSTRAINT whitelist_applications_interview_check CHECK (interview_status IN ('nao_agendada', 'agendada', 'realizada', 'ausente')),
        ADD COLUMN IF NOT EXISTS interview_scheduled_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS interview_reschedules INTEGER NOT NULL DEFAULT 0
          CONSTRAINT whitelist_applications_reschedule_check CHECK (interview_reschedules BETWEEN 0 AND 1),
        ADD COLUMN IF NOT EXISTS interview_result TEXT
          CONSTRAINT whitelist_applications_interview_result_check CHECK (interview_result IN ('aprovado', 'reprovado')),
        ADD COLUMN IF NOT EXISTS access_status TEXT NOT NULL DEFAULT 'nao_liberado'
          CONSTRAINT whitelist_applications_access_check CHECK (access_status IN ('nao_liberado', 'liberado', 'revogado')),
        ADD COLUMN IF NOT EXISTS access_changed_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS access_changed_by TEXT;

      CREATE TABLE IF NOT EXISTS auth_sessions (
        id BIGSERIAL PRIMARY KEY,
        token_hash TEXT NOT NULL CONSTRAINT auth_sessions_token_key UNIQUE,
        purpose TEXT NOT NULL CONSTRAINT auth_sessions_purpose_check CHECK (purpose IN ('admin', 'candidate')),
        discord_user_id TEXT NOT NULL,
        discord_username TEXT,
        display_name TEXT,
        level TEXT CONSTRAINT auth_sessions_level_check CHECK (level IN ('moderador', 'superior')),
        roblox_user_id TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL,
        CONSTRAINT auth_sessions_admin_has_level CHECK (purpose <> 'admin' OR level IS NOT NULL)
      );
      CREATE INDEX IF NOT EXISTS auth_sessions_expires_idx ON auth_sessions (expires_at);

      CREATE TABLE IF NOT EXISTS application_events (
        id BIGSERIAL PRIMARY KEY,
        application_id BIGINT NOT NULL REFERENCES whitelist_applications (id) ON DELETE CASCADE,
        visibility TEXT NOT NULL CONSTRAINT application_events_visibility_check CHECK (visibility IN ('publico', 'interno')),
        action TEXT NOT NULL,
        actor_discord_id TEXT,
        from_value TEXT,
        to_value TEXT,
        detail TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS application_events_app_idx ON application_events (application_id, created_at);

      CREATE TABLE IF NOT EXISTS application_notes (
        id BIGSERIAL PRIMARY KEY,
        application_id BIGINT NOT NULL REFERENCES whitelist_applications (id) ON DELETE CASCADE,
        author_discord_id TEXT NOT NULL,
        body TEXT NOT NULL CONSTRAINT application_notes_body_check CHECK (char_length(body) BETWEEN 1 AND 2000),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS application_notes_app_idx ON application_notes (application_id, created_at);

      CREATE TABLE IF NOT EXISTS audit_log (
        id BIGSERIAL PRIMARY KEY,
        actor_discord_id TEXT NOT NULL,
        action TEXT NOT NULL,
        target_type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        detail JSONB,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS audit_log_created_idx ON audit_log (created_at);

      CREATE TABLE IF NOT EXISTS rate_limit_hits (
        bucket TEXT NOT NULL,
        window_start TIMESTAMPTZ NOT NULL,
        hits INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (bucket, window_start)
      );

      CREATE TABLE IF NOT EXISTS notifications (
        id BIGSERIAL PRIMARY KEY,
        application_id BIGINT REFERENCES whitelist_applications (id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        payload JSONB NOT NULL,
        status TEXT NOT NULL DEFAULT 'pendente'
          CONSTRAINT notifications_status_check CHECK (status IN ('pendente', 'enviada', 'falhou')),
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS notifications_pending_idx ON notifications (status, created_at) WHERE status <> 'enviada';

      CREATE INDEX IF NOT EXISTS whitelist_applications_status_idx ON whitelist_applications (status, submitted_at);
      CREATE INDEX IF NOT EXISTS whitelist_applications_discord_user_idx ON whitelist_applications (discord_user_id);
      CREATE INDEX IF NOT EXISTS whitelist_applications_reject_idx ON whitelist_applications (roblox_id, reject_until);
    `,
  },
  {
    id: '004_owner_staff_cancel',
    sql: `
      ALTER TABLE whitelist_applications DROP CONSTRAINT IF EXISTS whitelist_applications_status_check;
      ALTER TABLE whitelist_applications ADD CONSTRAINT whitelist_applications_status_check
        CHECK (status IN ('em_analise', 'aprovada', 'reprovada', 'cancelada'));

      ALTER TABLE auth_sessions DROP CONSTRAINT IF EXISTS auth_sessions_level_check;
      ALTER TABLE auth_sessions ADD CONSTRAINT auth_sessions_level_check
        CHECK (level IN ('moderador', 'superior', 'proprietario'));

      -- Cargos da equipe. O nível é lido daqui a cada requisição: rebaixar ou remover tem efeito imediato.
      CREATE TABLE IF NOT EXISTS staff_members (
        discord_user_id TEXT PRIMARY KEY,
        level TEXT NOT NULL CONSTRAINT staff_members_level_check CHECK (level IN ('moderador', 'superior', 'proprietario')),
        display_name TEXT,
        granted_by TEXT NOT NULL,
        granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      -- Exatamente um proprietário por vez.
      CREATE UNIQUE INDEX IF NOT EXISTS staff_single_owner_uidx ON staff_members (level) WHERE level = 'proprietario';
    `,
  },
  {
    id: '005_oauth_account_links',
    sql: `
      -- Estados de OAuth: uso único, com validade curta. Guarda-se só o hash do state.
      CREATE TABLE IF NOT EXISTS oauth_states (
        id BIGSERIAL PRIMARY KEY,
        state_hash TEXT NOT NULL CONSTRAINT oauth_states_hash_key UNIQUE,
        provider TEXT NOT NULL CONSTRAINT oauth_states_provider_check CHECK (provider IN ('discord', 'roblox')),
        purpose TEXT NOT NULL CONSTRAINT oauth_states_purpose_check
          CHECK (purpose IN ('admin_login', 'candidate_login', 'link_roblox')),
        code_verifier TEXT,
        session_hash TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL,
        consumed_at TIMESTAMPTZ
      );
      CREATE INDEX IF NOT EXISTS oauth_states_expires_idx ON oauth_states (expires_at);

      -- Vínculo verificado pelo OAuth. Um Discord tem no máximo um Roblox, e um Roblox pertence a um único Discord.
      CREATE TABLE IF NOT EXISTS account_links (
        discord_user_id TEXT PRIMARY KEY,
        roblox_user_id TEXT NOT NULL CONSTRAINT account_links_roblox_key UNIQUE
          CONSTRAINT account_links_roblox_format CHECK (roblox_user_id ~ '^[0-9]{1,20}$'),
        discord_username TEXT,
        linked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `,
  },
];

// Garante que a lista de migrações é válida antes de tocar no banco.
function validateMigrations() {
  const seen = new Set();
  for (const migration of MIGRATIONS) {
    if (!migration.id || typeof migration.sql !== 'string' || !migration.sql.trim()) {
      throw new Error(`Migração inválida: ${migration.id || '(sem id)'}`);
    }
    if (seen.has(migration.id)) {
      throw new Error(`ID de migração duplicado: ${migration.id}`);
    }
    seen.add(migration.id);
  }
}

async function getAppliedIds(client) {
  const { rows } = await client.query('SELECT id FROM schema_migrations');
  return new Set(rows.map((row) => row.id));
}

// Executa o SQL da migração e grava o registro na mesma transação.
// Se qualquer passo falhar, tudo é desfeito: o SQL parcial e o registro.
async function applyMigration(client, migration) {
  await client.query('BEGIN');
  try {
    await client.query(migration.sql);
    await client.query('INSERT INTO schema_migrations (id) VALUES ($1)', [migration.id]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  }
}

async function runMigrations() {
  validateMigrations();

  const client = await getPool().connect();
  let locked = false;
  let connectionBroken = false;

  try {
    // Limite da sessão de migração. Não é aplicado às consultas normais do bot.
    await client.query(`SET statement_timeout = '${MIGRATION_STATEMENT_TIMEOUT}'`);

    // Bloqueia até que nenhuma outra instância esteja migrando.
    // O lock é de sessão: fica preso a esta conexão até ser liberado ou a conexão cair.
    log.info('Aguardando lock de migrações...');
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
    locked = true;

    // Criada dentro do lock para evitar corrida entre instâncias ao criar a tabela.
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // Lê o estado depois de obter o lock, para não usar informação desatualizada.
    const applied = await getAppliedIds(client);
    const pending = MIGRATIONS.filter((migration) => !applied.has(migration.id));

    log.info(`Migrações: ${applied.size} já aplicada(s), ${pending.length} pendente(s).`);

    for (const migration of pending) {
      log.info(`Aplicando migração ${migration.id}...`);
      try {
        await applyMigration(client, migration);
      } catch (err) {
        log.error(`Falha na migração ${migration.id}: ${err.message}. As alterações dela foram desfeitas.`);
        throw err;
      }
      log.info(`Migração ${migration.id} aplicada.`);
    }
  } finally {
    // Restaura a configuração da sessão antes de devolver a conexão ao pool.
    await client.query('RESET statement_timeout').catch(() => {
      connectionBroken = true;
    });

    if (locked) {
      await client
        .query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID])
        .catch((err) => {
          connectionBroken = true;
          log.error(`Falha ao liberar o lock de migrações: ${err.message}`);
        });
    }

    // Se a conexão estiver em estado incerto, ela é destruída em vez de reutilizada.
    client.release(connectionBroken);
  }

  log.info('Migrações concluídas.');
}

module.exports = { runMigrations, MIGRATIONS, MIGRATION_LOCK_ID };
