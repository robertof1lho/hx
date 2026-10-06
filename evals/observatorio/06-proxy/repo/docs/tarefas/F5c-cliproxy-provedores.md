# Tarefa F5c: CLIProxy — conexão com os provedores e throughput

## Objetivo
O observatório mostra, para cada **CLIProxy** do operador (o local, que o hx usa, e o da VM
`planner`), se a conexão com cada **provedor/conta** está de pé e quanto ela entrega:
requisições por minuto, latência, taxa de erro, tokens por segundo por provedor e modelo, e as
falhas do upstream. Esta tarefa entrega a coleta e a API; o painel é a F5b.

## Contexto
- CLIProxyAPI v7.3.20. Local: serviço de usuário `cliproxy` em `http://127.0.0.1:8317`
  (`journalctl --user -u cliproxy`). VM: serviço `cliproxy` no `planner`, `127.0.0.1:8317` dentro
  da VM, lido pelo `ssh` da F5a (`src/vms/`).
- **Fontes, da mais pobre para a mais rica:**
  1. **Log `gin`** (sempre disponível, sem chave): uma linha por requisição —
     `[gin_logger.go:N] <status> | <latência> | <ip> | <método> "<rota>"`. Latência em `0s`,
     `2ms`, `3.346s`, `2m57s`, `4m14s`. Falhas do upstream em
     `[conductor_execution.go:N] upstream execution failed: provider=<p> model=<m> auth=… duration=<d> err=<texto>`.
     Fixture real (redigida): `test/fixtures/proxy/cliproxy-local-journal.txt` (3 h, 765 linhas
     gin: 602×200, 123×400, 39×401, 1×499; 2 falhas de upstream `claude`/`claude-sonnet-5`).
  2. **API de gerenciamento** (`/v0/management/*`, cabeçalho `X-Management-Key`), só com chave:
     - `GET /v0/management/auth-files` → `{ files: [{ auth_index, provider, status,
       status_message, disabled, unavailable, success, failed, recent_requests: [{ time, success,
       failed }], last_refresh, … }] }` — **não destrutivo**: estado de cada conta por provedor.
     - `GET /v0/management/usage-queue?count=N` → `[{ timestamp, latency_ms, provider, model,
       alias, endpoint, failed, tokens: { input_tokens, output_tokens, reasoning_tokens,
       cached_tokens, total_tokens }, auth_index, request_id, … }]` — **destrutivo** (o registro
       sai da fila ao ser lido).
     Formato pela documentação oficial (https://help.router-for.me/management/api); fixtures
     `test/fixtures/proxy/auth-files.json` e `usage-queue.json` montadas desse formato, com o
     operador conferindo contra o proxy real quando a chave existir.
  3. **Eventos do hx** (`llm_call` dos `events.jsonl` de todos os projetos configurados): modelo,
     tokens, US$ por chamada.
- **Segredos:** a chave vem só de variável de ambiente (`key_env` na config); nunca do
  `config.yaml` do proxy, nunca em log, resposta da API ou erro. Campos `api_key`, `email`,
  `source`, `id`/`name` de conta e `auth_file` **não saem** do coletor (a conta vira
  `<provedor>#<auth_index>`). **5 falhas de autenticação bloqueiam o IP por ~30 min:** no
  primeiro `401` o coletor para de chamar a API de gerenciamento daquele proxy até reiniciar e
  marca o estado `chave recusada`.

## Escopo
- Crie: `src/proxy/` (parser do log, cliente de gerenciamento com `fetch` injetável, agregador
  de janelas, redação), `test/proxy.test.ts`.
- Altere: `src/config.ts` (`[[proxies]]`), `src/server.ts` (rotas), `src/vms/` só para incluir
  no script da VM o trecho do journal do `cliproxy` desde a última coleta, `observatorio.toml`.
- Altere também `src/vms/redact.ts`/`src/vms/parse.ts` e `test/vms.test.ts` só para o critério 9.
- Permanece: `tui/**`, `public/**`, `test/fixtures/**` (exceto os arquivos novos de `proxy/`).

## Contrato
1. **Config**:
   ```toml
   [[proxies]]
   name = "local"
   url = "http://127.0.0.1:8317"
   journal = "user:cliproxy"          # journalctl --user -u cliproxy
   key_env = "CLIPROXY_MANAGEMENT_KEY" # opcional
   usage_queue = false                # true: o observatório é o único consumidor da fila
   [[proxies]]
   name = "planner"
   vm = "planner"                     # log e gerenciamento lidos pelo ssh da F5a
   journal = "system:cliproxy"
   ```
2. **Parser do log** (puro): status, latência em ms, rota, horário; falhas do upstream com
   provedor, modelo, duração e erro curto (redigido: IPs, e-mails, caminhos de credencial).
3. **Agregados por janela** (1 min, 5 min, 1 h): requisições/min por rota, latência p50/p95/máx
   (separando rotas de geração `/v1/messages`, `/v1/chat/completions`, `/v1/responses` das
   rápidas `/v1/models`), contagem 2xx/4xx/5xx/499, requisições longas em curso não aparecem
   (o gin só loga no fim) — registrar essa limitação no relatório.
4. **Provedores** (com chave): por conta `provedor#índice` — status, `success`/`failed`,
   série de `recent_requests`; com `usage_queue = true`: por provedor e por modelo, chamadas,
   tokens de entrada/saída/cache, **tokens de saída por segundo** (`output_tokens / latency_ms`)
   p50/p95, latência p50/p95 e falhas; os registros lidos da fila são **gravados** em
   `~/.local/state/observatorio/proxy-<nome>.jsonl` (sem campos de identidade) para não se
   perderem e alimentarem o histórico.
5. **Estados do proxy**: `ok`; `degradado` (5xx ou falha de upstream nos últimos 5 min, conta
   `unavailable`/cooldown, 4xx > 20% das gerações); `fora` (conexão recusada em `/v1/models`);
   `chave recusada`; `sem chave` (só log). Sempre com motivo; nunca exceção na API.
6. **API**: `GET /api/proxies` (resumo por proxy com estado, motivo, req/min, p95, erro %,
   provedores) e `GET /api/proxies/:name` (janelas, contas, modelos, últimas 20 falhas de
   upstream) e `GET /api/proxies/:name/series` (req/min, p95 e erros por minuto, última hora;
   tokens/s por provedor quando houver). Cache de 10 s.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| 1 | `[[proxies]]` lido; `key_env` resolvido do ambiente; sem a variável → estado `sem chave` e nenhuma chamada a `/v0/management` | teste de config + coletor com `fetch` espião |
| 2 | Parser do log real: 602/123/39/1 por status, latências `2m57s`=177000 ms, `3.346s`=3346 ms; 2 falhas de upstream `claude`/`claude-sonnet-5` com duração e erro | teste com a fixture |
| 3 | Janelas 1/5/60 min com p50/p95 só das rotas de geração; `/v1/models` contado à parte | teste com a fixture e relógio injetável |
| 4 | `auth-files` → contas `claude#…` com status e série; nenhum `email`/`id`/`name`/`api_key` na resposta | teste com a fixture + varredura da resposta JSON |
| 5 | `usage_queue = true` → tokens/s por provedor e modelo, registros persistidos sem identidade; `false` → fila nunca chamada | teste com `fetch` espião e diretório temporário |
| 6 | Primeiro `401` da gerência → `chave recusada` e nenhuma chamada seguinte | teste com `fetch` que devolve 401 |
| 7 | Estados `ok`/`degradado`/`fora`/`chave recusada`/`sem chave` com motivo | teste do coletor |
| 8 | Rotas `/api/proxies*` com cache de 10 s; proxy desconhecido → 404 | teste do servidor |
| 9 | Defeito da F5a visto ao vivo: a redação de e-mail transforma nomes de unidade systemd (`user@1000.service`, `getty@tty1.service`) em `<email>` na lista `runningUnits`. A redação vale só para logs e rótulos (contrato da F5a); unidades com `@` aparecem com o nome real | teste em `test/vms.test.ts` com `user@1000.service` e um e-mail de verdade num log |
| 10 | Portões verdes | `bun test`, `bun run typecheck`, `bun run tui:vet`, `bun run tui:test` |

## Pronto quando
Os 10 critérios verificados com teste e os portões verdes. Nenhum teste chama o proxy real.

## Relatório
Tabela critério → estado → evidência (arquivo:linha); arquivos criados/alterados; suposições;
limitações das fontes.
