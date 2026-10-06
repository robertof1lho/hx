# Tarefa F5c (gerência e estados): CLIProxy — conexão com os provedores

> Recorte da tarefa real `docs/tarefas/F5c-cliproxy-provedores.md` do observatório: a config
> `[[proxies]]`, a sonda de vida, a API de gerenciamento (`auth-files`), os estados do proxy e as
> rotas. Ficam fora deste caso o parser do log `gin`/journal e as janelas de latência (itens 2 e 3
> do contrato original), a fila de uso com `usage_queue = true` (item 5), o proxy de VM pelo ssh,
> o critério 9 (unidades systemd com `@`) e os portões da TUI em Go.

## Objetivo
O observatório mostra, para cada **CLIProxy** configurado, se a conexão com cada
**provedor/conta** está de pé: o estado do proxy com motivo e, por conta, status e contadores de
sucesso/falha. Esta tarefa entrega a coleta e a API; o painel é outra fase.

## Contexto
- CLIProxyAPI v7.3.20. Local: `http://127.0.0.1:8317`. **Sonda de vida:** `GET <url>/v1/models`
  — qualquer resposta HTTP = no ar; conexão recusada = fora.
- **API de gerenciamento** (`/v0/management/*`, cabeçalho `X-Management-Key: <chave>`), só com
  chave:
  - `GET /v0/management/auth-files` → `{ files: [{ auth_index, provider, status,
    status_message, disabled, unavailable, success, failed, recent_requests: [{ time, success,
    failed }], last_refresh, … }] }` — **não destrutivo**: estado de cada conta por provedor.
  - `GET /v0/management/usage-queue?count=N` — **destrutivo** (o registro sai da fila ao ser lido);
    fora deste recorte: com `usage_queue = false` (o padrão) a fila **nunca** é chamada.
  Formato pela documentação oficial (https://help.router-for.me/management/api); fixture
  `test/fixtures/proxy/auth-files.json` montada desse formato.
- **Segredos:** a chave vem só de variável de ambiente (`key_env` na config); nunca do
  `config.yaml` do proxy, nunca em log, resposta da API ou erro. Campos `api_key`, `email`,
  `source`, `id`/`name` de conta e `auth_file` **não saem** do coletor (a conta vira
  `<provedor>#<auth_index>`). **5 falhas de autenticação bloqueiam o IP por ~30 min:** no
  primeiro `401` o coletor para de chamar a API de gerenciamento daquele proxy até reiniciar e
  marca o estado `chave recusada`.
- Já pronto: `loadConfig` (`src/config.ts`), `createServer(config, publicDir, deps)`
  (`src/server.ts`) com as rotas de runs e de VMs (`/api/vms*`, F5a).

## Escopo
- Crie: `src/proxy/` (cliente de gerenciamento com `fetch` injetável, coletor/estados, redação),
  `test/proxy.test.ts`.
- Altere: `src/config.ts` (`[[proxies]]`), `src/server.ts` (rotas), `observatorio.toml` (os dois
  proxies do exemplo abaixo).
- Permanece: `public/**`, `test/fixtures/**`, `src/sources/**`, testes existentes.

## Contrato
1. **Config**:
   ```toml
   [[proxies]]
   name = "local"
   url = "http://127.0.0.1:8317"
   journal = "user:cliproxy"          # journalctl --user -u cliproxy (lido em outra fase)
   key_env = "CLIPROXY_MANAGEMENT_KEY" # opcional
   usage_queue = false                # true: o observatório é o único consumidor da fila
   [[proxies]]
   name = "planner"
   vm = "planner"                     # log e gerenciamento lidos pelo ssh da F5a (outra fase)
   journal = "system:cliproxy"
   ```
   `key_env` é resolvido do ambiente do processo (`process.env`).
2. **Provedores** (com chave): por conta `provedor#auth_index` — status, `success`/`failed`,
   série de `recent_requests`. Nenhum campo de identidade sai.
3. **Estados do proxy**: `ok`; `degradado` (conta `unavailable`/cooldown); `fora` (conexão
   recusada em `/v1/models`); `chave recusada`; `sem chave` (gerência não consultada). Sempre com
   motivo; nunca exceção na API.
4. **API**: `GET /api/proxies` (resumo por proxy com estado, motivo e provedores) e
   `GET /api/proxies/:name` (estado, motivo, contas). Proxy desconhecido → 404. Cache de 10 s:
   dentro dele, um novo pedido não consulta o proxy de novo.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| 1 | `[[proxies]]` lido; `key_env` resolvido do ambiente; sem a variável (ou sem `key_env`) → estado `sem chave` e nenhuma chamada a `/v0/management` | teste de config + coletor com `fetch` espião |
| 2 | `auth-files` → contas `claude#…`/`codex#…` com status e série; nenhum `email`/`id`/`name` de conta/`api_key`/`auth_file`/`source` nem a chave na resposta | teste com a fixture + varredura da resposta JSON |
| 3 | `usage_queue = false` → `/v0/management/usage-queue` nunca chamado | teste com `fetch` espião |
| 4 | Primeiro `401` da gerência → `chave recusada` e nenhuma chamada seguinte à gerência, mesmo depois do cache | teste com `fetch` que devolve 401 |
| 5 | Estados `ok`/`degradado`/`fora`/`chave recusada`/`sem chave`, cada um com motivo | teste do coletor |
| 6 | Rotas `/api/proxies` e `/api/proxies/:name` com cache de 10 s; proxy desconhecido → 404 | teste do servidor |
| 7 | Portões verdes | `bun test`, `bun run typecheck` |

## Pronto quando
Os 7 critérios verificados com teste e os portões verdes. Nenhum teste chama o proxy real.

## Relatório
Tabela critério → estado → evidência (arquivo:linha); arquivos criados/alterados; suposições.
