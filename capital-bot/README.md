# CAPITAL CITY — Bot de Whitelist

Bot oficial de Whitelist da CAPITAL CITY. Esta é a **primeira etapa**: base do projeto, conexão com o Discord, API de saúde e conexão com o PostgreSQL. O sistema completo de Whitelist ainda não foi implementado.

## Tecnologias

- Node.js 18.17+ (testado com 22)
- discord.js 14
- Express 4
- PostgreSQL (driver `pg`)
- Railway para hospedagem

## Estrutura

```
src/
├── index.js                  # Ponto de entrada e encerramento seguro
├── config/                   # Variáveis de ambiente e validação
├── database/                 # Conexão PostgreSQL e migrações
├── discord/
│   ├── client.js             # Criação do client e carregamento de comandos/eventos
│   ├── register-commands.js  # Registro dos comandos slash na API do Discord
│   ├── commands/             # Comandos slash (ping.js)
│   └── events/               # Eventos do Discord (ready, interactionCreate)
├── api/
│   ├── server.js             # Express, CORS restrito, erros e 404
│   ├── middleware/auth.js    # Autenticação Bearer entre site e bot
│   └── routes/               # Rotas (/health)
├── notifications/            # Notificações internas ao canal de log
├── integrations/             # Integração com o site (estrutura)
├── services/                 # Serviços e funções auxiliares (permissões)
└── utils/logger.js           # Logs organizados por nível
```

## Como rodar localmente

1. Instale as dependências:
   ```bash
   npm install
   ```
2. Crie o arquivo de variáveis a partir do exemplo e preencha os valores:
   ```bash
   cp .env.example .env
   ```
3. Registre os comandos slash no Discord (uma vez, e sempre que criar comandos novos):
   ```bash
   npm run register
   ```
4. Inicie o bot:
   ```bash
   npm start
   ```
5. Teste a API:
   ```bash
   curl http://localhost:3000/health
   ```

Para um PostgreSQL local rápido, use Docker:
```bash
docker run --name capital-pg -e POSTGRES_PASSWORD=senha -e POSTGRES_DB=capital -p 5432:5432 -d postgres:16
```
E em `.env`: `DATABASE_URL=postgres://postgres:senha@localhost:5432/capital`

## Variáveis de ambiente

| Variável | Obrigatória | Descrição |
|---|---|---|
| `DISCORD_TOKEN` | Sim | Token do bot (Discord Developer Portal → Bot) |
| `DISCORD_CLIENT_ID` | Sim | ID da aplicação (General Information) |
| `DATABASE_URL` | Sim | String de conexão do PostgreSQL |
| `BOT_API_TOKEN` | Sim | Chave compartilhada com o site, mínimo 32 caracteres |
| `DISCORD_GUILD_ID` | Não | ID do servidor, para registrar comandos na hora |
| `DISCORD_ADMIN_ROLE_IDS` | Não | IDs dos cargos administrativos, separados por vírgula |
| `DISCORD_LOG_CHANNEL_ID` | Não | Canal para notificações internas |
| `DATABASE_SSL` | Não | `true` se o banco exigir SSL |
| `ALLOWED_ORIGIN` | Não | Origem do site permitida pelo CORS |
| `PORT` | Não | Porta da API (padrão 3000; o Railway define sozinho) |
| `LOG_LEVEL` | Não | `error`, `warn`, `info` ou `debug` |

Gere o `BOT_API_TOKEN` com:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## Deploy no Railway

1. Suba o projeto para um repositório no GitHub (sem o `.env`).
2. No Railway: **New Project → Deploy from GitHub repo**.
3. Adicione o plugin **PostgreSQL** ao projeto. Ele cria `DATABASE_URL` automaticamente; no serviço do bot, referencie-a como `${{Postgres.DATABASE_URL}}`.
4. Em **Variables**, configure as demais variáveis da tabela acima.
5. O Railway usa `railway.json`: inicia com `npm start` e verifica `/health`.
6. Rode `npm run register` localmente (com as mesmas credenciais) ou em um shell do Railway para registrar os comandos.

## Segurança

- Tokens e senhas só entram por variável de ambiente. Nada fica no código.
- `.env` está no `.gitignore`.
- A rota `/health` não expõe versão, configuração ou dados privados.
- Rotas administrativas futuras exigirão `Authorization: Bearer <BOT_API_TOKEN>`, comparado em tempo constante.
- Comandos administrativos futuros devem usar `services/permissions.js` (`isAdmin`), baseado nos cargos em `DISCORD_ADMIN_ROLE_IDS`.

## Próximas etapas

- Sistema de Whitelist (formulário, fila de análise, aprovação e reprovação).
- Rotas da API para o site enviar solicitações.
- Integração real em `src/integrations/site.js`.
- Notificações automáticas ao staff e ao candidato.

## Whitelist: envio de candidaturas

`POST /api/whitelist/applications` recebe o formulário do site (25 respostas em `answers` e os campos principais).

- **Pública**, porque o navegador do candidato chama a rota. Não usa `BOT_API_TOKEN`, que nunca vai para o frontend.
- **Validação completa no servidor**, com as mesmas regras do site (`src/whitelist/questions.js`). Campos desconhecidos e divergências entre campos principais e respostas são recusados.
- **Protocolo gerado no servidor** (`CC-AAAA-XXXXXX`), devolvido só depois que o INSERT é confirmado.
- **Status inicial `em_analise`**. Esta rota nunca aprova nem reprova. Roblox e Discord são gravados como não verificados.
- **Anti-duplicação:** no banco, não há duas candidaturas pendentes para o mesmo Roblox ou Discord. Depois de reprovação, é permitido enviar de novo.
- **Limite:** 5 envios por IP a cada 15 minutos (`WHITELIST_RATE_LIMIT_MAX`). Com `TRUST_PROXY=1`, o IP real é lido atrás do Railway.

Respostas: `201` com `{ ok, protocol }`; `400` com `fields` (nomes dos campos, sem valores); `409` duplicidade pendente; `413` corpo acima de 50 KB; `415` tipo não JSON; `429` limite excedido; `503` banco indisponível.

### Testes

Os testes usam um banco separado, que precisa se chamar `capital_test`. Eles recusam qualquer outra URL.

```bash
TEST_DATABASE_URL=postgres://usuario:senha@host:5432/capital_test npm test
```

## Fase 1: operações da whitelist (backend)

Implementado e testado: envio com sessão e idempotência, regra de 48 horas após reprovação, decisões com motivo, observações internas, entrevista com um único reagendamento, liberação e revogação de acesso, auditoria, painel do candidato (somente os próprios dados) e rate limit no PostgreSQL.

Ainda não ligado (depende de credenciais, Fase 2 e 4):
- Login OAuth com Discord e Roblox. Sessões só são criadas pelo callback do OAuth, que ainda não existe.
- Envio real de notificações ao Discord. Ficam na tabela `notifications` com status `pendente`.

Rotas administrativas (sessão de administrador): `/api/admin/dashboard`, `/api/admin/applications`, `/api/admin/applications/:id`, `.../approve`, `.../reject`, `.../notes`, `.../interview`, `.../access/release` (superior), `.../access/revoke` (superior), `/api/admin/audit`.
Rota do candidato (sessão de candidato): `/api/candidate/applications`.

O envio agora exige a sessão do candidato e o cabeçalho `Idempotency-Key` (16 a 64 caracteres, letras, números, `-` e `_`).

## Segurança de sessão, cargos e cancelamento (Fase 4 parcial)

**Comunicação entre domínios.** O navegador só envia cookies a uma API de outro site com `SameSite=None; Secure`, e navegadores que bloqueiam cookies de terceiros impedem esse caminho. Por isso a arquitetura recomendada é mesmo site: o site na Vercel encaminha `/api/*` para a Railway (reescrita no `vercel.json`), e o cookie passa a ser de primeira parte com `SameSite=Lax`. A configuração CORS continua valendo para qualquer chamada direta, e só o site oficial recebe `Access-Control-Allow-Credentials`. **Essa reescrita ainda não foi testada em produção.**

**CSRF.** Ações que mudam dados exigem origem igual a `ALLOWED_ORIGIN`. Origem estranha é sempre recusada, e requisição sem origem com cookie também.

**Cargos.** O nível de cada administrador é lido da tabela `staff_members` a cada requisição. Rebaixar ou remover tem efeito imediato. Existe exatamente um proprietário, definido por `OWNER_DISCORD_ID`, que só o próprio proprietário pode gerenciar. Superiores e moderadores não listam, concedem nem removem cargos.

**Cancelamento.** `POST /api/candidate/applications/:protocolo/cancel`, somente enquanto a candidatura estiver em análise. Não grava motivo e não bloqueia novo envio.

**Rotas novas.** `GET /api/me` (identidade e nível, sem token), `POST /api/auth/logout` (revoga a sessão no servidor), `GET|POST /api/admin/staff` e `DELETE /api/admin/staff/:discordId` (somente proprietário).

## Login oficial (OAuth) — configuração pendente

O código está pronto e testado com provedores simulados. **Para funcionar de verdade, você precisa criar os aplicativos e preencher as variáveis.** Nenhuma credencial real foi usada.

### Discord (login de candidato e de administrador)
1. Acesse https://discord.com/developers/applications e crie um aplicativo.
2. Em **OAuth2**, copie o **Client ID** e gere o **Client Secret**.
3. Em **OAuth2 → Redirects**, adicione: `https://SEU-BACKEND/api/auth/discord/callback`.
4. Preencha no Railway: `DISCORD_OAUTH_CLIENT_ID`, `DISCORD_OAUTH_CLIENT_SECRET`, `DISCORD_OAUTH_REDIRECT_URI`.

### Roblox (vínculo da conta de jogo)
1. Acesse o Roblox Creator Hub (Open Cloud) e crie um aplicativo OAuth.
2. Cadastre a redirect URI: `https://SEU-BACKEND/api/auth/roblox/callback`.
3. Conceda os escopos `openid` e `profile`.
4. Preencha: `ROBLOX_OAUTH_CLIENT_ID`, `ROBLOX_OAUTH_CLIENT_SECRET`, `ROBLOX_OAUTH_REDIRECT_URI`.

**Confirme os endpoints (`src/auth/oauth.js`) na documentação oficial de cada plataforma antes do primeiro teste real.**

### Variáveis comuns
- `FRONTEND_URL`: endereço do site na Vercel (para onde o login retorna).
- `ALLOWED_ORIGIN`: o mesmo endereço do site.

### O que o fluxo garante
- Discord: `state` de uso único, validade de 10 minutos, identidade obtida no endpoint oficial (nunca dos parâmetros da URL).
- Roblox: PKCE (S256), verificador só no servidor, state preso à sessão que iniciou o vínculo.
- Vínculo: um Discord tem um Roblox, e um Roblox pertence a um único cadastro. Conflitos são recusados, inclusive em requisições simultâneas.
- Login de administrador: só com cargo ativo na equipe, conferido no banco a cada requisição.

### Pendências conhecidas
- Desfazer um vínculo errado ainda não tem rota (exige procedimento administrativo).
- Os testes reais com Discord e Roblox dependem das credenciais acima.
